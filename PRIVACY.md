# Privacy Policy — WA Web Tweaks

Effective date: 25 December 2026

WA Web Tweaks is a browser extension that customizes the appearance of WhatsApp
Web and can locally remember messages and media you have already viewed so that
deleted ones can still be shown back to you. This policy explains exactly what
the extension does with your data.

## Short version

- **The extension has no servers.** It has no account system, no analytics, no
  telemetry, no crash reporting and no advertising.
- **Nothing is sold or shared.** No data is transmitted to the developer or to
  any third party.
- **Everything is stored locally in your browser profile**, with the single
  caveat that settings use the browser's own `storage.sync` area (see below).

## What is stored, and where

| Data | Where it lives | Why | How long |
| --- | --- | --- | --- |
| Settings (toggles, colours, layout options, background metadata, global default background metadata) | `chrome.storage.sync` | Remember your preferences | Until you reset or uninstall the extension |
| Per-chat and global default background images | `chrome.storage.local` (data URLs, including `watBg:default`) | Paint the chosen background in that chat or in chats without their own | Until you remove the background, reset or uninstall |
| Recovered message text | In memory, and optionally `chrome.storage.session` while "Remember across reloads" is enabled | Restore the text of messages you had already seen when WhatsApp replaces them with a deletion notice | Session only; cleared when the browser closes, or from the popup |
| Cached media belonging to seen messages (photos, video, audio, files) | IndexedDB owned by the extension's service worker (`chrome-extension://` or `moz-extension://` origin) | Keep a deleted photo or voice note viewable when WhatsApp revokes the original blob URL | Oldest-first eviction past 100 files, 100 MB or 30 days by default (all configurable in the popup; age expiry can be disabled with 0); optional clear on browser startup; **Clear media cache** wipes it immediately |

Notes:

- `chrome.storage.sync` is managed by your browser. If you have browser sync
  enabled, your browser vendor may sync those settings between your own devices
  under its own terms. The extension itself never sends them anywhere.
- `chrome.storage.session` is memory-backed in Chrome and Firefox and is
  discarded when the browser session ends.
- Cached media lives on the extension's origin, not on `web.whatsapp.com`, so
  WhatsApp's own page scripts cannot read it.
- Media bytes move from the page to the worker in bounded chunks over extension
  messaging. Chunked uploads are assembled in the worker's memory, written to the
  extension-origin IndexedDB store, and incomplete uploads are discarded after 60
  seconds or when the worker is restarted. This transfer is local to your browser.
- The extension never writes recovered content to `storage.local` or
  `storage.sync`.

## Network activity

The extension makes only these network requests, and only on your behalf:

1. **Media proxy fetch.** When deleted-message recovery is enabled and its
   media cache (`deleted.cacheMedia`, on by default) is active, the background
   service worker fetches media URLs that WhatsApp Web is already displaying,
   using your existing WhatsApp session cookies, so the bytes can be saved
   locally before WhatsApp revokes them. The content script and the proxy accept
   only `https:` URLs on `web.whatsapp.com` and `*.whatsapp.net`; the proxy checks
   the final redirect target and response protocol against the same allowlist,
   and both paths cap a single response at 32 MB. The bytes are returned to your
   own tab and stored locally; they are never sent to the developer or anyone
   else.
2. **WhatsApp Web itself**, which you already have open in your browser.

There are no other outbound requests. No remote scripts or remote code are
loaded or executed.

## Permissions

- **`storage`** — save your settings (`storage.sync`), background images
  (`storage.local`) and optional session text cache (`storage.session`).
- **`unlimitedStorage`** — allow large per-chat background images and the
  bounded extension-origin media store (IndexedDB) without hitting the default
  storage quota.
- **`https://web.whatsapp.com/*`** — inject the content scripts that apply the
  visual tweaks and detect the current chat, and let the popup tell "WhatsApp is
  open" from "this is another site".
- **`https://*.whatsapp.net/*`** — fetch media from WhatsApp's CDN inside the
  service worker, because the page itself is blocked by CORS.

The extension deliberately does **not** request `tabs`, `scripting`, `webRequest`,
`history`, `bookmarks`, `clipboardRead` or any other broad permission.

## Your controls

- **Clear text cache** in the popup removes the recovered-text cache immediately.
- **Clear media cache** removes all cached media bytes immediately. The
  **Cache photos, audio and video** switch stops collecting new media without
  deleting what is already stored, and **Remember across reloads** removes the
  saved session text cache when turned off.
- **Media cache limits** lets you choose the maximum file count (1–5000),
  maximum total size (50 MB–2 GB in the popup; stored or imported values are
  clamped to 1 MB–4 GB) and maximum age in days (0 disables age expiry; default
  30 days), and turn **Clear on startup** on or off. The
  background worker applies these limits when media is written, when the popup
  changes them, and when the browser profile starts.
- **Remove default background** deletes the global default background metadata
  and its stored image. Per-chat backgrounds can be removed individually.
- **Reset everything** removes all extension settings, background images
  (including the default), and stored caches.
- **Uninstalling** the extension removes its storage and IndexedDB databases.

## Deleted-message recovery

This feature is opt-in and off by default. When enabled, it remembers content
of messages that were already delivered to and displayed on your device. It
cannot recover content that never reached your browser, and it refuses to
restore anything it cannot tie to the same conversation with certainty. All of
this processing happens locally; recovered text and media never leave your
browser.

## Relationship with WhatsApp

WA Web Tweaks is an unofficial, independent project. It is not affiliated with,
endorsed by or connected to WhatsApp LLC or Meta Platforms, Inc. "WhatsApp" is a
trademark of its respective owner and is used only to describe what the
extension works with. Use of the extension is subject to WhatsApp's own terms of
service; the extension is intended for appearance only and does not automate
messaging.

## Contact

For privacy questions or data-removal requests, open an issue on the project's
source repository. Since the extension collects and transmits no data, there is
nothing for the developer to delete on your behalf — all data stays in your
browser and is removed by the controls listed above.
