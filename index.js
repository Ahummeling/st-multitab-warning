/**
 * Warns when SillyTavern is open in more than one tab or on more than one device.
 *
 * Each open page keeps its own copy of the lorebooks. When a page with an old copy
 * saves a lorebook, it writes the whole old lorebook back over newer edits.
 * Each page writes a small "still open" record to a file on the server, reads the
 * records of the other pages, and shows a warning when another page is open or
 * was used after this page was loaded.
 */

const FILE_NAME = 'st-multitab-warning.json';
const HEARTBEAT_MS = 30_000;
// Two pages that write the file at the same time can remove each other's record.
// A random delay makes this rare, and the next heartbeat adds the record again.
const JITTER_MS = 5_000;
const SETTLE_MS = 3_000;
// Browsers can run the timers of hidden tabs only once a minute.
const ACTIVE_MS = 150_000;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PAGES = 100;
const SESSION_KEY = 'st-multitab-warning.earlier-page-ids';
const MAX_EARLIER_PAGES = 20;
const LOG_PREFIX = '[MultitabWarning]';

const context = SillyTavern.getContext();
const pageId = context.uuidv4();
// A reload keeps sessionStorage, so these records are this tab before each reload.
const earlierPageIds = readEarlierPageIds();
sessionStorage.setItem(SESSION_KEY, JSON.stringify([pageId, ...earlierPageIds].slice(0, MAX_EARLIER_PAGES)));
const device = describeDevice();

/** Server clock minus local clock, in milliseconds. Devices can have different clocks. */
let serverOffset = 0;
/** Server time of the first heartbeat of this page. */
let openedAt = null;
/** The records of all pages, as last read or written. */
let pages = {};
let busy = false;
/** The warning that is shown now, or null. */
let warning = null;
/** The warning whose banner was dismissed, or null. The pill stays. */
let dismissed = null;
let banner = null;
let pill = null;

function readEarlierPageIds() {
    try {
        const ids = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? '[]');
        return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
    } catch {
        return [];
    }
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const serverNow = () => Date.now() + serverOffset;

function describeDevice() {
    const agent = navigator.userAgent;
    const system = /Windows/.test(agent) ? 'Windows'
        : /Android/.test(agent) ? 'Android'
            : /iPhone|iPad/.test(agent) ? 'iOS'
                : /Mac OS X/.test(agent) ? 'macOS'
                    : /Linux/.test(agent) ? 'Linux' : 'an unknown system';
    const browser = /Edg\//.test(agent) ? 'Edge'
        : /OPR\//.test(agent) ? 'Opera'
            : /Firefox\//.test(agent) ? 'Firefox'
                : /Chrome\//.test(agent) ? 'Chrome'
                    : /Safari\//.test(agent) ? 'Safari' : 'A browser';
    return `${browser} on ${system}`;
}

function formatTime(serverTime) {
    const date = new Date(serverTime - serverOffset);
    const today = new Date().toDateString() === date.toDateString();
    return today
        ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : date.toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
}

function readServerTime(response) {
    const serverTime = Date.parse(response.headers.get('Date') ?? '');
    if (!Number.isNaN(serverTime)) serverOffset = serverTime - Date.now();
}

async function readPages() {
    const response = await fetch(`/user/files/${FILE_NAME}?t=${Date.now()}`, { cache: 'no-store' });
    readServerTime(response);
    if (response.status === 404) return {};
    if (!response.ok) throw new Error(`Reading ${FILE_NAME} failed (HTTP ${response.status}).`);
    const data = await response.json().catch(() => null);
    return isRecord(data?.pages) ? data.pages : {};
}

function writePages(nextPages) {
    const bytes = new TextEncoder().encode(JSON.stringify({ pages: nextPages }));
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return fetch('/api/files/upload', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        body: JSON.stringify({ name: FILE_NAME, data: btoa(binary) }),
    });
}

async function heartbeat() {
    if (busy) return;
    busy = true;
    try {
        const stored = await readPages();
        const now = serverNow();
        openedAt ??= now;
        const next = {};
        for (const [id, page] of Object.entries(stored)) {
            if (isRecord(page) && Number.isFinite(page.lastSeen) && now - page.lastSeen < KEEP_MS) next[id] = page;
        }
        next[pageId] = { device, openedAt, lastSeen: now };
        pages = Object.fromEntries(Object.entries(next)
            .sort(([, a], [, b]) => b.lastSeen - a.lastSeen)
            .slice(0, MAX_PAGES));
        render(now);
        const response = await writePages(pages);
        if (!response.ok) throw new Error(`Writing ${FILE_NAME} failed (HTTP ${response.status}).`);
    } catch (error) {
        console.warn(LOG_PREFIX, error);
    } finally {
        busy = false;
    }
}

function otherPages() {
    return Object.entries(pages).filter(([id, page]) => {
        if (id === pageId) return false;
        // A duplicated tab copies sessionStorage. Its original keeps sending records after this page opened.
        if (earlierPageIds.includes(id) && page.lastSeen <= openedAt) return false;
        return true;
    });
}

function findWarning(now) {
    const others = otherPages();
    // Version 1.0 marked a page as closed when it was closed.
    const active = others.filter(([, page]) => !page.closed && now - page.lastSeen < ACTIVE_MS);
    if (active.length > 0) {
        return {
            kind: 'active',
            ids: active.map(([id]) => id),
            label: 'Open elsewhere',
            text: 'SillyTavern is also open in another tab or on another device. '
                + 'If both copies save, the older copy can undo edits made in the other one, for example in lorebooks. '
                + 'Close the other copy, or reload it (F5) before you use it.',
            details: 'Also open: ' + active
                .map(([, page]) => `${page.device} (opened ${formatTime(page.openedAt)})`)
                .join('; '),
            buttons: [{ label: 'Dismiss', onClick: dismissBanner }],
        };
    }

    // This page stays out of date until it is reloaded, also after the banner is dismissed.
    const usedLater = others.filter(([, page]) => page.lastSeen > openedAt);
    if (usedLater.length > 0) {
        const [latestId, latest] = usedLater.reduce((a, b) => (b[1].lastSeen > a[1].lastSeen ? b : a));
        return {
            kind: 'stale',
            ids: [`${latestId}@${latest.lastSeen}`],
            label: 'Reload needed',
            text: 'SillyTavern was used in another tab or on another device after this page was loaded. '
                + 'This page can still hold old lorebooks, and saving here can undo the newer edits. '
                + 'Reload this page before you edit anything.',
            details: `Last used: ${latest.device} at ${formatTime(latest.lastSeen)}`,
            buttons: [
                { label: 'Reload now', onClick: () => location.reload() },
                { label: 'Dismiss', onClick: dismissBanner },
            ],
        };
    }

    return null;
}

function render(now) {
    warning = findWarning(now);
    if (!warning) {
        hidePill();
        hideBanner();
        return;
    }
    showPill(warning);
    if (isDismissed(warning)) {
        hideBanner();
    } else {
        showBanner(warning);
    }
}

// The banner shows again when a copy opens, or when a copy is used later, but not when a copy goes away.
function isDismissed({ kind, ids }) {
    return dismissed?.kind === kind && ids.every(id => dismissed.ids.includes(id));
}

function dismissBanner() {
    dismissed = warning;
    hideBanner();
}

function reopenBanner() {
    if (!warning) return;
    dismissed = null;
    showBanner(warning);
}

function showPill({ label, details }) {
    if (!pill) {
        pill = document.createElement('div');
        pill.id = 'multitab_warning_pill';
        pill.setAttribute('role', 'button');
        pill.tabIndex = 0;
        pill.addEventListener('click', reopenBanner);
        pill.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') reopenBanner();
        });
        const topBar = document.getElementById('top-settings-holder');
        if (topBar) {
            topBar.append(pill);
        } else {
            pill.classList.add('multitab_warning_pill_floating');
            document.body.append(pill);
        }
    }
    const icon = document.createElement('i');
    icon.className = 'fa-solid fa-triangle-exclamation';
    const text = document.createElement('span');
    text.className = 'multitab_warning_pill_label';
    text.textContent = label;
    pill.replaceChildren(icon, text);
    pill.title = `${details}\nClick for details.`;
}

function hidePill() {
    pill?.remove();
    pill = null;
}

function showBanner({ text, details, buttons }) {
    if (!banner) {
        banner = document.createElement('div');
        banner.id = 'multitab_warning';
        banner.setAttribute('role', 'alert');
        document.body.append(banner);
    }
    const icon = document.createElement('i');
    icon.className = 'fa-solid fa-triangle-exclamation multitab_warning_icon';
    const message = document.createElement('div');
    message.className = 'multitab_warning_text';
    const main = document.createElement('div');
    main.textContent = text;
    const extra = document.createElement('div');
    extra.className = 'multitab_warning_details';
    extra.textContent = details;
    message.append(main, extra);
    const actions = document.createElement('div');
    actions.className = 'multitab_warning_actions';
    for (const { label, onClick } of buttons) {
        const button = document.createElement('div');
        button.className = 'menu_button';
        button.setAttribute('role', 'button');
        button.tabIndex = 0;
        button.textContent = label;
        button.addEventListener('click', onClick);
        actions.append(button);
    }
    banner.replaceChildren(icon, message, actions);
}

function hideBanner() {
    banner?.remove();
    banner = null;
}

function scheduleHeartbeat(delay) {
    setTimeout(async () => {
        await heartbeat();
        scheduleHeartbeat(HEARTBEAT_MS + Math.random() * JITTER_MS);
    }, delay);
}

jQuery(() => {
    heartbeat();
    // A second heartbeat soon after loading adds this page again if another page removed it.
    scheduleHeartbeat(SETTLE_MS + Math.random() * JITTER_MS);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') heartbeat();
    });
    window.addEventListener('pageshow', event => {
        if (event.persisted) heartbeat();
    });
    // A closing page does not write the file: it cannot read the newest records first,
    // so it would remove the records of pages that opened after its last heartbeat.
    // Other pages count it as closed when its heartbeats stop.
});
