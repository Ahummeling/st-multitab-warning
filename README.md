# st-multitab-warning

A SillyTavern extension that warns you when SillyTavern is open in more than one browser tab or on more than one device.

## Why

Each open SillyTavern page keeps its own copy of your lorebooks. When a page with an old copy saves a lorebook, it writes the whole old lorebook back. Edits that you made in another tab or on another device are then lost without any message.

## What it does

Every open page writes a small "still open" record to your SillyTavern server about every 30 seconds. Each page reads the records of the other pages and shows a warning:

- **Open elsewhere:** SillyTavern is open in another tab or on another device right now. Close the other copy, or reload it (F5) before you use it.
- **Reload needed:** SillyTavern was used in another tab or on another device after this page was loaded. This page can hold old lorebooks. Click **Reload now** before you edit anything.

A warning first shows as a banner at the top of the screen. When you click **Dismiss**, the banner closes, but a yellow pill stays in the top bar for as long as the warning is true. Click the pill to see the banner again. On a narrow screen, the pill shows only the warning icon.

The banner shows again by itself when the warning changes, for example when another copy opens.

It works across browsers and devices that use the same SillyTavern server and the same user account.

## Install

In SillyTavern, open **Extensions**, click **Install extension**, and enter:

```
https://github.com/Ahummeling/st-multitab-warning
```

## Notes

- The records are kept in `data/<user>/user/files/st-multitab-warning.json`. Records older than 7 days are removed.
- Each record holds a random page id, the browser and system name (for example "Chrome on Windows"), and two times. It holds no chat or lorebook content.
- The SillyTavern server console shows an `Uploaded file` line each time a page writes its record.
- A closed tab is counted as closed when its records stop, after up to 2.5 minutes. Until then, the other pages show **Open elsewhere**, and then **Reload needed**. Browsers slow down hidden tabs, so a shorter time could count a hidden tab as closed.

## License

MIT
