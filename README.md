# WA Web Tweaks

Personal UI customizations for **WhatsApp Web**, as a browser extension. No dependencies,
no account, no telemetry, no developer servers: your settings and recovered content stay
in your browser (see [Privacy](PRIVACY.md)). The interface is available in English and
Italian.

- **OLED dark mode** — true `#000000` surfaces, which on OLED panels literally switches
  off unlit pixels. The palette can also be **custom**: pick your own background,
  surface, text, accent and incoming/outgoing bubble colours (or use the Red, Blue,
  Purple, Amber or Green presets) for a red, blue or any-colour theme.
- **Deleted message recovery** — remembers the text of messages you have already read
  and puts it back in place of the "message deleted" notice, painted **red** so it is
  obvious that message was deleted rather than never sent. Its local media cache has
  configurable file, size and age limits, optional clear-on-startup, and chunks large
  transfers so big attachments do not hit a single-message limit.
- **Per-chat backgrounds** — a colour, gradient or image applied to the conversation you
  pick, plus an optional global default background for chats without their own. Images
  support four fit modes (cover, contain, stretch, tile), a position anchor (center,
  top/bottom/left/right, corners) and live effects (blur, brightness, contrast,
  saturation, grayscale and sharpness).
- **Settings search** — a search bar at the top of the popup filters settings and
  editors by name/hint, opening collapsed sections and revealing matches hidden by the
  current selection.
- **Privacy blur** — photos, videos and thumbnails stay blurred until you hover the
  message, and the chat list can be blurred until you hover a row, so a glance at
  your screen does not reveal the chat. **Privacy mode** blurs the whole app on demand
  (shortcut `Alt+Shift+P`), and **Blur when window loses focus** does it automatically
  while the browser window is in the background.
- **Persistent last seen** — re-displays the last-seen line WhatsApp showed and then
  hid. It only ever repeats what WhatsApp already displayed to you.
- **Layout tweaks** — compact chat list, wide conversation panel, hidden read receipts,
  adjustable chat text size, conversation density (message spacing and bubble width),
  and optional hidden profile photos.
- **Backups and shortcuts** — export/import all settings (including background images),
  download recovered messages, and toggle the main features from the keyboard.

## Screenshots

All screenshots below use a **synthetic demo conversation** — fabricated names, messages and
illustrations; no real chats or accounts — with the real unpacked extension loaded against
that page. Regenerate them with `node tools/make-screenshots.mjs`.

| Stock WhatsApp Web | OLED dark mode |
|:---:|:---:|
| ![Stock WhatsApp Web](docs/screenshots/before.png) | ![OLED dark mode](docs/screenshots/oled-dark.png) |
| **Custom palette (Purple preset)** | **Per-chat background image** |
| ![Custom purple palette](docs/screenshots/custom-palette.png) | ![Per-chat background image](docs/screenshots/chat-background.png) |
| **Deleted-message recovery** | **Privacy blur (chat list + media)** |
| ![Deleted-message recovery](docs/screenshots/deleted-messages.png) | ![Privacy blur](docs/screenshots/privacy-blur.png) |
| **Layout tweaks** (compact list, wide panel, density, hidden read receipts) | **Settings popup** |
| ![Layout tweaks](docs/screenshots/layout-tweaks.png) | <img src="docs/screenshots/popup.png" width="240" alt="Settings popup" /> |

## Installation

WA Web Tweaks is distributed from **GitHub** as source and as ZIP archives attached to
the repository's Releases page. It is not listed in the Chrome Web Store or any other
browser store. Each ZIP has `manifest.json` at its root, ready to load unpacked.

### Chrome / Edge / Brave / Opera

1. Download `wa-web-tweaks-<version>.zip` from the latest GitHub release and unzip it
   (or clone this repository and use the project folder directly)
2. Open `chrome://extensions` (on Edge, `edge://extensions`)
3. Enable **Developer mode** in the top right
4. Click **Load unpacked** and select the unzipped `wa-web-tweaks-<version>` folder
   (or the cloned project folder)
5. Open `https://web.whatsapp.com` (or reload the tab if it was already open)

To update, download the new release ZIP, replace the unpacked folder, and click
**Reload** in `chrome://extensions`.

### Firefox

The repository `manifest.json` is Chrome-clean. The Firefox release ZIP injects the
gecko-specific manifest fields (add-on id, minimum version, data-collection declaration
and an event-page background script list).

1. Download `wa-web-tweaks-<version>-firefox.zip` from the latest GitHub release and
   unzip it (or build it from a clone with
   `node tools/package-zip.mjs --target firefox`)
2. Open `about:debugging#/runtime/this-firefox`
3. Click **Load Temporary Add-on…**
4. Select the `manifest.json` inside the extracted folder

> On Firefox a manual install is **temporary**: repeat it on every browser start. A
> permanent install requires a build signed by Mozilla (for example through an
> addons.mozilla.org unlisted listing). GitHub distribution alone cannot bypass that
> requirement.

After installing, a welcome page opens. All settings live in the popup, reachable from
the icon in the browser toolbar.

## Structure

```
manifest.json               Chrome-clean Manifest V3. content_scripts[0].js order matters.
_locales/
  en/messages.json          English UI strings (default locale).
  it/messages.json          Italian UI strings.
src/
  shared/
    defaults.js             Settings schema, shared by popup, content scripts and worker.
    i18n.js                 chrome.i18n wrapper, page localisation and fallback strings.
  background/
    service-worker.js       First-run page, shortcuts, media fetch proxy and media store.
  content/
    namespace.js            Single global namespace (window.WAT).
    bootstrap.js            Entry point: reads settings, starts everything, exposes messages.
    core/
      selectors.js          All DOM selectors, as fallback chains.
      util.js               Shared DOM/string helpers.
      settings.js           Read/write against chrome.storage.sync.
      registry.js           Feature registry + apply/dispatch engine.
      dom-watcher.js        SPA observer, route changes, re-init on remount.
      chat-identity.js      Identifies the open conversation, preferring a stable JID.
      row-sequence.js       Pure diff of the visible message-id sequence (no DOM).
      media-cache.js        Page-side media capture, chunked transfer and worker store client.
      diagnostics.js        Selector audit and dark-mode verdict.
    features/
      oled-dark.{css,js}      OLED dark mode.
      deleted-messages.{css,js} Deleted message recovery.
      deleted/
        text.js             Multilingual notice matching, moderation detection, cleaning.
        rows.js             Row identity, direction, text, sequence and slot helpers.
        render.js           Recovered-block rendering, media rendering and DOM repair.
        indicator.js        Recovery indicator in the conversation header.
        store.js            Session-only recovered-text persistence.
      chat-background.{css,js}  Per-chat backgrounds and global default fallback.
      layout.{css,js}        Compact list, wide panel, read receipts, privacy blur,
                             privacy mode, auto-blur on focus loss, conversation
                             density, chat text size, hidden avatars.
      last-seen.{css,js}     Persistent last-seen line.
  popup/
    popup.html              Popup markup; loads shared scripts and sections in order.
    popup.css
    core.js                 Shared state, helpers, settings read/write and utilities.
    deleted.js              Deleted-message recovery section.
    backgrounds.js          Chat detection, per-chat and default backgrounds.
    advanced.js             Backup, diagnostics, health checks and reset.
    popup.js                Control binding and initialisation.
  welcome/                  First-run page.
  assets/icons/             Icons (generated, see below).
tools/
  check-syntax.mjs          Syntax, JSON, manifest, asset and localisation validation.
  row-sequence.test.mjs     Recovery pairing tests (deletion, scroll, chat switch).
  deleted-messages.test.mjs End-to-end feature tests against a stub DOM.
  hardening.test.mjs        Media allowlist/caps, chunked worker store, chat identity,
                            backgrounds, popup controls and settings sanitisation.
  browser-smoke.mjs         Real Chromium/Chrome smoke test over the CDP pipe.
  make-icons.mjs            Generates the PNG icons. Plain Node, no dependencies.
  package-zip.mjs           Release-ready Chrome/Firefox zips with manifest validation.
package.json                npm scripts (still zero dependencies).
PRIVACY.md                  Privacy policy matching local storage and network behaviour.
CHANGELOG.md                Release notes.
.github/workflows/ci.yml    CI: checks, unit tests, browser smoke and both builds.
.github/workflows/release.yml Tag-driven GitHub Release with both zips attached.
```

## Commands

There is no `npm install`: **there are no dependencies**. You only need Node for the
tools.

```bash
node tools/check-syntax.mjs        # syntax, JSON, manifest, versions, assets and _locales checks
node tools/row-sequence.test.mjs   # recovery pairing tests (deletion, scroll, chat switch)
node tools/deleted-messages.test.mjs # end-to-end feature tests against a stub DOM
node tools/hardening.test.mjs      # media/chunking, identity, backgrounds and popup tests
node tools/browser-smoke.mjs       # real-browser smoke test (clean skip if no browser)
node tools/make-icons.mjs          # regenerate the PNG icons
node tools/package-zip.mjs         # build Chrome and Firefox zips, validating the manifest
# package-zip options: --target chrome|firefox|all, --out custom-name.zip
# browser-smoke options: --require-browser, --browser <path>
# browser-smoke env: WAT_BROWSER, CHROME_BIN, CHROMIUM_BIN
npm run check                      # syntax + unit/feature tests + browser smoke
npm run smoke                      # real-browser smoke test only
```

`tools/browser-smoke.mjs` is dependency-free (Node `--remote-debugging-pipe`, no
WebSocket or npm packages). It launches a temporary headless Chromium/Chrome profile with
the unpacked extension, intercepts `https://web.whatsapp.com/*` with a local fixture via
CDP Fetch so no network request or WhatsApp account is needed, and checks popup controls
and storage persistence, content-script injection, computed privacy/density CSS, JID chat
identity, auto-blur, the global default background, deleted-message recovery, live
settings propagation and the worker's chunked media store round-trip/pruning/clear. The
temporary profile is removed on exit. With no browser installed it skips cleanly (exit 0)
unless `--require-browser` is passed; `--browser` or `WAT_BROWSER` overrides the
executable. Branded Google Chrome builds block `--load-extension` on extension pages, so
use Chromium or Chrome for Testing for the smoke test; CI downloads Chrome for Testing
and runs it with `--require-browser`.

## Releasing

Releases are published from Git tags by `.github/workflows/release.yml`:

1. Update the version in `manifest.json`, `package.json`, the fallback in
   `src/content/namespace.js` and `CHANGELOG.md` (and bump `NS.BUILD`).
2. Commit the change, then push a matching tag:

```bash
git tag v0.5.0
git push origin v0.5.0
```

The workflow verifies the tag matches `manifest.json`, runs all checks, feature tests,
the real-browser smoke test and both ZIP builds, then creates the GitHub Release with
`wa-web-tweaks-<version>.zip` and `wa-web-tweaks-<version>-firefox.zip` attached.
`node tools/check-syntax.mjs` also checks that `manifest.json`, `package.json` and the
content-script fallback version agree. To build the same archives locally:
`node tools/package-zip.mjs`.

## How it works, and why

### The dark mode has to force WhatsApp's theme first

This is the single most important detail in the project, and the original version got it
wrong: the theme looked completely inert.

Overriding WhatsApp's CSS variables on their own does **nothing**. Its dark palette is
gated behind a theme flag — the `dark` class on `<html>` and `<body>`, and, crucially,
on every `.color-refresh` wrapper, plus a `data-theme` attribute in newer builds. Unless
that flag is set, the dark branch of WhatsApp's stylesheet is never active and our
overrides have nothing to act on.

So `oled-dark.js` does two things, in this order:

1. **Force the theme on** — adds `dark` to `<html>`, `<body>` and every `.color-refresh`
   wrapper, strips the light-theme classes, and sets `data-theme="dark"`. This re-runs on
   every apply pass, because React keeps adding new `.color-refresh` wrappers.
2. **Then override the tokens** to true black via `oled-dark.css`.

The popup exposes this as **Force WhatsApp's dark theme**. Turning it off restores the
classes and `data-theme`/`data-color-scheme` values that were there before we forced it,
so your own theme choice is left alone. The `<meta name="color-scheme">` tag is only
created if it did not exist, and its previous content is restored when forcing stops.

If dark mode ever looks inert again, open the popup: the status panel under **Advanced**
reports each precondition separately — whether our class is on `<html>`, whether
WhatsApp's theme is active, how many `.color-refresh` wrappers carry `.dark`, whether our
stylesheet is actually injected and whether it loads last, which tokens resolved, and
what colour the main panels actually got painted.

### CSS variables, not class selectors

WhatsApp Web offers no API for extensions. Its HTML uses generated class names
(`._3q2s`, `._19e3`, `._1l12d`, …) that are regenerated on every release: a selector
that relies on one stops working without warning, often overnight.

The client does expose its design tokens as CSS custom properties with stable, semantic
names (`--panel-background`, `--incoming-background`, `--primary`, …). That is why
`oled-dark.css` overrides ~180 variables instead of writing per-element rules: it is
shorter, more precise, and far more resistant to change.

**Project rule:** allowed selectors are `data-*`, `aria-*`, `role`, `id` and tags. Never
a class that starts with `_`.

One consequence worth knowing: `#main` is deliberately **not** given a hardcoded black
background in `oled-dark.css`. Per-chat backgrounds paint there via `[data-wat-chat-bg]`,
and an `!important` black rule would outrank them and erase the user's chosen background.
The chat list sidebar is safe, since no custom background is ever applied there. Current
WhatsApp builds id that sidebar `#pane-side` (older builds `#side`), so sidebar-scoped
rules match `:is(#side, #pane-side)`; the chat rows are virtualized FlatList rows
(`[role="row"]` / `[data-testid^="list-item-"]`) with inline height + `translateY`
offsets. **Compact chat list** scales those rows with the CSS `scale` property (top-left
origin, width compensated by `1 / 0.82`), which multiplies with the inline transform
offset so rows stay aligned and renders children uniformly. The legacy `#side` rules are
scoped with `#side:not(:has(#pane-side))` so their old 32px image sizing cannot touch
current avatars; in compact rows only the outer avatar wrapper is enlarged by `1 / 0.82`
using its inline `--x-width`/`--x-height`, and the `<img>` is forced to 100% of that
wrapper (WhatsApp sizes the image itself at 48px, which otherwise left a dark crescent
inside the 48px circular frame) so profile pictures render complete and undistorted. **Wide
conversation panel** narrows the sidebar pane (the direct parent of `#side`, 30% / max
566px) to 24% / max 380px, giving the space to the conversation; the legacy `#grid`
max-width override is kept for older builds. **Hide profile photos** hides the sidebar
`<img>` avatars and the `[data-testid="conversation-header-avatar"]` header avatar.

Newer builds tint message hover with `color-mix(..., rgb(var(--WDS-accent-RGB)) 12%)`
instead of the legacy `--outgoing-background-highlight` token, and draw a top-right hover
glow with `rgba(var(--WDS-systems-bubble-surface-outgoing-RGB), …)`. `oled-dark.css`
neutralises the accent inside outgoing rows and overrides the bubble `-RGB` triplets and
state-layer tokens alongside the hex surfaces, so hovering your own message is black/
neutral, never green — with black bubbles the triplet is `0, 0, 0` and the state layers
are transparent.

### Custom palette

`dark.palette` can be `oled`, `soft` or `custom`. With `custom`, the popup exposes six
colour pickers (`dark.custom`: `bg`, `surface`, `text`, `accent`, `bubbleOut`,
`bubbleIn`) plus presets (Red, Blue, Purple, Amber, Green) that fill them in. Colours are
validated as `#rrggbb` at both popup and content boundaries; invalid values fall back to
the defaults.

`oled-dark.js` adds `wat-custom-palette` on `<html>` and writes the colours as `--wat-p-*`
custom properties (plus their `r, g, b` triplets and a computed on-accent contrast colour).
`oled-dark.css` then maps both WhatsApp's legacy tokens and its WDS tokens onto those six
colours, deriving hover/active/border/dim shades with `color-mix()`. With a custom
palette the `wat-black-bubbles` class is not applied, so the chosen bubble colours win
over the Pure black bubbles toggle (the popup hides that switch in custom mode).

### Why `dom-watcher.js` exists

WhatsApp Web is a React SPA: switching chats never reloads the page. A content script
injected once would be useless after the first navigation. The watcher handles:

- a single `MutationObserver` on `#app` with a debounced callback (WhatsApp mutates the
  DOM constantly; reacting to every mutation would lock up the browser);
- route changes via `popstate`, `hashchange` and an intercepted `history.pushState`;
- **re-initialisation** when React replaces `#app` (logout, account switch, forced
  update) — the number one cause of "the extension stopped working";
- idempotent `apply()`: every pass can repeat without double effects.

### Why there is no build step

Manifest V3 content scripts **do not support `import`/`export`**, not even in MV3 (a
confirmed limitation; only the service worker accepts `"type": "module"`). Every file
therefore attaches itself to `window.WAT`, and the manifest's `js` array defines load
order. The result is that you can read, edit and reload the extension with no
`npm install` and no toolchain. Packaging (`tools/package-zip.mjs`) is only a file copy
plus injecting Firefox-only manifest keys into the Firefox zip; `manifest.json` in the
repository stays Chrome-clean.

UI strings live in `_locales/en/messages.json` and `_locales/it/messages.json`.
`src/shared/i18n.js` wraps `chrome.i18n`, localises `data-i18n*` markup and keeps the
English inline fallbacks used by tests and by browsers without the extension API.
`tools/check-syntax.mjs` verifies locale key parity, placeholder parity and that every
referenced key exists in both locales.

If TypeScript is ever wanted, the path is known: bundle to **IIFE** with esbuild, one
build line. Not needed for the current code.

### Why deleted-message recovery is conservative

A recovered message is left **in place**, in its original position in the conversation,
and is painted with a red wash. That colour is deliberate policy, not decoration: it is
the evidence that this specific message was deleted by the sender. A recovered message
rendered normally would be indistinguishable from one that was never deleted, and
silently rewriting history is exactly what this feature must not do. A small button in the
conversation header — the leftmost of WhatsApp's own header controls, beside the search
field — counts what was recovered and stays dim and icon-only when nothing has been
recovered, so a chat with no deletions does not cry wolf. It is in the header rather than
floating in a corner because that is where status belongs, and because the button adopts
the class of the control next to it, so it matches that build's metrics and hover instead
of restating them here.

Recovered text is matched to the deletion notice **by position**, and it is not a guess.

The notice's own `data-id` cannot be used. That attribute identifies a *message*, and
WhatsApp renders every "message deleted" placeholder with the same non-message value, so
a notice's id is shared with every other notice in the chat — and, once one is on screen,
shared with the log itself, which makes it look to the diff like a scroll rather than a
deletion. Keying anything by it collapsed a whole chat's worth of deletions into a single
unusable pairing; the diagnostics call the count `ids N distinct, M shared`.

So the identity is the pair of ids on either side of the row, `(previous id, next id)`.
`core/row-sequence.js` diffs the sequence of message ids in the log against the previous
pass: an id that arrived, in the exact position an id we remembered just left, is that
message's replacement. A run of deletions lines up one to one, so deleting several
messages at once still pairs correctly, and two adjacent notices get distinct slots
because each one's neighbour is the other.

Position, not `offsetTop`. That distinction is the whole reason this works: a pixel offset
moves when older history loads above the row, when *we* insert a recovered block
underneath it, and it survives a reload in `storage.session` while the layout it was
measured in does not — three separate ways to restore the wrong message into the wrong
place. The id sequence moves for exactly one reason, a row was added or removed.

The diff also has to stay quiet about everything that is not a deletion, because a
pairing that turns out wrong is what this feature must never do. Scrolling slides the
rendered window, new messages append, older history prepends, and a virtualised list
remounts rows; none of those may produce a pairing. So: nothing is paired unless it sits
inside the aligned changed run, an id that was already in the log is never treated as an
arrival (that is what a scroll looks like), a wholesale replacement of the list starts the
sequence over instead of pairing across two conversations, and a vacated slot stays
claimable for four seconds only, and a vacancy whose message is still rendered is never
claimed at all — sliding a virtualised window retires ids it then immediately re-renders
elsewhere, so without that check every scroll would leave a false pairing behind.
`tools/row-sequence.test.mjs` covers each of those, including the case that started this:
several deletions sharing one notice id, which must each resolve to their own message.

**The last check.** Before any claim is accepted, the candidate message id is looked up in
the live row list. If it is currently rendered as an intact message, the claim is refused:
a message that is on screen, whole, in this chat, has not been deleted. This is what makes
"it restored a message that was never deleted" structurally impossible rather than merely
unlikely, and it is counted as `live-refused` in the diagnostics.

Three more refusals, all counted: the entry must belong to the chat currently open
(`wrong-chat`), the directions must agree when both are known, and a message deleted by
Meta as reported ("…because it was reported") is never restored at all — that content
never reached your device, so there is nothing to recover and showing it would be false.

A notice we have nothing for is counted as **historical** and otherwise left alone: it was
already deleted before the extension saw the chat, or before this tab was reloaded. Those
used to be counted as failures, which buried the numbers that actually mattered.

React deletes anything it did not create whenever it re-renders a row, so a recovered block
is re-attached on the next pass if it disappears (`repaired` in the diagnostics) — keyed by
the same slot identity, so it survives the row element being replaced. When the element
does go, it is found back by slot; falling back to the `data-id` only happens when that
value is unique in the log, since matching on a shared one would put one message's text
in another message's row.

### Photos, audio and files

With deleted-message recovery enabled, its media cache (`deleted.cacheMedia`, on by
default) also keeps the bytes of media belonging to messages you have seen, so a deleted
photo or voice note can still be opened and saved. The popup exposes it under **Deleted
messages → Cache photos, audio and video**, shows how many files and bytes are stored
next to the recovered-text counts, and has a separate **Clear media cache** action. Turning
the switch off stops new captures without deleting what is already cached. Leaving recovery
off also stops all media fetching.

This has one hard consequence worth understanding: **WhatsApp serves media as `blob:`
URLs that it revokes the instant the message leaves the DOM, which is exactly what
deletion does.** There is no URL left to fetch afterwards. Media is therefore captured
eagerly, while each row is still intact and on screen. A photo you scrolled past before
this feature was enabled — or one in a chat that was never opened — cannot be recovered.
That is a platform limit, not a bug.

Capture is retried rather than taken once, because "not readable yet" and "nothing here"
are different answers. WhatsApp loads thumbnails lazily and mints document URLs only when
the attachment is opened, so a first pass over a photo that has not decoded finds no source
— and since the row is not re-indexed afterwards, a single attempt would have dropped the
message forever while it sat on screen, intact and readable. Rows whose bytes are not
available are retried on later passes, up to a bounded number of attempts so a broken
thumbnail cannot become a busy loop (`media ok` / `gave-up` / `waiting` in the
diagnostics).

Whether a row *counts* as carrying media is a deliberately wider question than whether it
has a URL yet: a document, a sticker or a poll has no fetchable source until it is opened,
so asking only for sources would classify those messages as empty and drop the whole row
from the cache before anyone looked. Images small enough to be an avatar, a reaction or a
quote-header thumbnail are excluded by size rather than by wrapper, because those wrappers
move between builds — storing a contact's face as "the media of this message" is worse
than storing nothing.

Documents remain the hard case. A document that was never opened has no bytes to read, so
it is captured only if you happened to open it while the message was still on screen. The
recovered block then shows the text and timestamp with no attachment, which is the honest
result rather than a broken player.

Two further caveats:

- Same-origin `blob:` URLs and `data:` URLs are read locally. Absolute `https:` sources
  point at WhatsApp's CDN, which sends no CORS headers for the page origin — so those are
  fetched by the service worker under the scoped host permissions instead, and the bytes
  come back to the page. Both the content-script reader and the proxy only accept
  `https://` URLs on `web.whatsapp.com` and `*.whatsapp.net`, the worker checks the final
  redirect target and response protocol against the same allowlist, and both paths cap a
  single response at 32 MB. Any other host or scheme is rejected rather than retried
  directly; the direct same-origin fallback is limited to `https://web.whatsapp.com/`.
  A read that still fails (CDN unreachable, worker not loaded) is silent by design, but
  the diagnostics say *why* (`present` / `calls` / `ok` / `gave-up` and failure counters,
  including `blocked`).
- Media goes to an IndexedDB store owned by the background service worker on the
  **extension** origin (`chrome-extension://…` or `moz-extension://…`), not the page
  origin. Content scripts transfer bytes as base64 in bounded chunks over extension
  messaging; WhatsApp's own page scripts cannot read that database. It is still local
  disk and never leaves the machine.

Text is kept in memory; when **Remember across reloads** is on it is copied to
`chrome.storage.session`, which caps at 10 MB and is useless for photos, so the two caches
are separate. Turning **Remember across reloads** off also removes the saved session copy
immediately.

The media cache is bounded by `settings.media` and configurable in the popup under
**Deleted messages → Media cache limits**: at most 100 files, 100 MB and 30 days by
default. `maxAgeDays: 0` disables age expiry so entries last until the file-count or size
limit evicts them. Entries are evicted oldest-first when an upload or the popup's prune
request exceeds a limit, and the service worker runs maintenance on
`chrome.runtime.onStartup`: it either empties the store when **Clear on startup** is on,
or prunes by age, file count and total size using your synced settings. **Clear text
cache** in the popup wipes only the recovered-text cache and its session state, **Clear
media cache** revokes page-side object URLs and wipes only the stored media bytes, and
**Reset everything** clears both as well as background images and settings.

Media bytes travel between the page and the worker in chunks: one runtime message carries
at most 512 KB of base64 (`MEDIA_CHUNK_CHARS`), so larger photos, audio and video use
`wat-media-put-begin`, `wat-media-put-chunk` and `wat-media-put-abort`, and reads use
`wat-media-get-chunk` (`wat-media-get` returns only metadata for chunked records). Chunked
records live in the `chunks` store of the worker's IndexedDB database (schema version 2);
the store caps base64 data at 48 MB and keeps the 32 MB per-response fetch cap. Small
legacy `wat-media-put`/`wat-media-get` records remain readable and writable for
compatibility. Chunk sizes, indexes and upload IDs are validated, orphaned uploads expire
after 60 seconds, and at most four uploads are kept in flight.

### Per-chat backgrounds, the global default and chat identity

Backgrounds can be a solid colour, a CSS gradient or a raster image, either for one
conversation or as a global default (`backgrounds.default`) shown in any chat without its
own entry. A chat-specific entry always wins over the default. The default is kept apart
from `backgrounds.items` with the fixed id `default` and key `__default__`; its image is
stored in `storage.local` as `watBg:default`, alongside the per-chat images. Image
pickers open in a persistent extension window: native file dialogs close the action
popup on some platforms, which would discard the selection before it can be applied.
The **Wallpaper for all chats (default fallback)** editor sets or removes it, the
**Wallpaper for the current chat** editor applies one to the conversation detected with
**Detect**, and **Image dimming** controls the dark veil that keeps message text
readable. The custom background is painted on `#main` (`data-testid="conversation-panel-
wrapper"`), WhatsApp's real wallpaper container. WhatsApp's own wallpaper layers inside
it — the masked low-opacity doodle overlay (`[data-testid^="conversation-background"]`),
stock wallpaper image/thumbnail/dim layers and legacy `data-asset-*` layers — are hidden
while a custom background is active. Painting the doodle overlay itself (as older builds
did) only produced a masked, faint texture instead of the image. **Remove doodle
wallpaper** hides the `conversation-background-*` overlay and legacy `data-asset-*` layers
when no custom background is set (a stock wallpaper chosen inside WhatsApp itself is
left alone; an active custom background hides it too).

Conversations are identified by a stable WhatsApp JID whenever one is available
(`core/chat-identity.js`), in this order: a JID in the URL, a JID-bearing `data-*`
attribute on the conversation pane or on a header/contact node, the JID embedded in a
legacy message `data-id` (`false_<jid>_<message-id>` or `true_<jid>_<message-id>`), and
the chat JID stored in WhatsApp's `model-storage` **IndexedDB** (current clients render
bare message ids in the DOM; the `message` store keys are
`false_<chatJid>_<message-id>` / `true_<chatJid>_<message-id>`, so looking up a visible
message id yields the phone number `@c.us`, privacy `@lid` or group `@g.us` JID; unique
chat-store name matching is used as a fast path). An explicit non-JID chat `data-*`
identifier and, as a last resort, the contact display name from the header are kept for
clients where no stable id can be obtained. The IndexedDB lookup is asynchronous: the
header name is used provisionally, the JID is cached per visible message id, and a
re-apply is requested as soon as it resolves. Attributes that describe the pane's UI
state (chat theme, wallpaper, `data-chat-open="1"`, …), static header chrome labels
("Profile details", …) and generic or wallpaper-asset values (`default`, `main`,
`default_chat_wallpaper`, …) are never used as chat keys: they would collide across
chats and with the global default. JID keys survive contact renames and are shared by
backgrounds and deleted-message recovery; two contacts saved under the same display name
still get distinct keys. Entries and recovery caches saved by older builds under the
display name are matched and migrated to the JID when the chat is detected (a
label-matched legacy background is automatically re-keyed to the JID once adopted), and
saving again re-keys them. While a custom background is painted, every
WhatsApp wallpaper layer in the conversation pane (doodle overlay, stock wallpaper
image/thumbnail/dim, legacy theme assets) is hidden, so only the chosen background is
visible; the popup background report prints a `layers` line when any extra layer was
found and how many were hidden. While a background image is still being read from
`storage.local` the report shows `painted   applying…` and refreshes itself once the
paint lands, so it never falsely warns that the background was never set.

Background entries are validated at every boundary (storage load, popup editor, backup
import and content-script paint): colours must be `#RRGGBB`, gradients must use an allowed
linear/radial/conic gradient syntax without `url()`, `image-set()` or `var()`, images must
be raster base64 data URLs, `fit` must be one of `cover`/`contain`/`fill`/`tile`,
`position` one of the nine CSS anchors, and the image-effect fields are clamped (`blur`
0–20 px, `brightness`/`contrast` 0.5–1.5, `saturate` 0–2, `grayscale`/`sharpen` 0–1;
defaults are the neutral identity) and the dimming value is clamped to 0–0.8. The global
default is sanitised the same way and cannot be smuggled into the per-chat item list. A
tampered backup or stored value therefore cannot inject arbitrary CSS or remote image
URLs. Image effects are applied as a CSS `filter` on a full-bleed `#main::before` layer
behind the conversation UI (never on `#main` itself, which would blur message text);
sharpness uses an injected SVG unsharp-mask filter (`feGaussianBlur` + `feComposite`
arithmetic).

## Privacy and readability

**Layout → Blur media until hover** adds one class to `<html>`; the CSS blurs
`img`, `video` and background-image thumbnails inside message rows until the row is
hovered or focused. **Blur chat list until hover** does the same for sidebar rows, and
**Hide profile photos** hides the sidebar/header avatars. **Privacy mode** blurs the whole
app until switched off and can be toggled with `Alt+Shift+P`; **Blur when window loses
focus** applies the same blur automatically while the browser window or tab is in the
background (`blur`/`focus` and `visibilitychange` events). These are purely visual: the
bytes are still loaded by WhatsApp and nothing is hidden from the page, so they protect
against a glance at the screen, not against someone with DevTools.

**Chat text size** overrides the message text only, leaving timestamps and the rest of
the interface at WhatsApp's own scale. *Default* keeps WhatsApp's size. **Message spacing**
adds 0–16 px of vertical gap between message rows, and **Bubble width** caps message
bubbles at 45–100% of the conversation pane; both default to WhatsApp's own layout when
set to 0.

## Backups, downloads and shortcuts

- **Advanced → Backup** exports a JSON file containing the sync settings (including the
  global default background) and every background image from `storage.local` (per-chat
  and default); importing it validates and restores both. The file is local and is never
  uploaded by the extension.
- **Deleted messages → Download .txt** writes the recovered list to a plain-text file,
  and the five most recent recoveries are shown directly in the popup.
- Keyboard shortcuts (rebindable at `chrome://extensions/shortcuts`):

  | Shortcut | Toggles |
  | --- | --- |
  | `Alt+Shift+D` | Deleted-message recovery |
  | `Alt+Shift+O` | OLED dark mode |
  | `Alt+Shift+B` | Blur media until hover |
  | `Alt+Shift+P` | Privacy mode |

  The service worker flips the setting in `storage.sync`; the content script's storage
  listener applies it immediately.

## Diagnostics

WhatsApp changes its DOM without notice, so sooner or later a feature will switch off. In
the popup: **Advanced → Open diagnostics**.

Every selector in use is listed with its match count alongside the detected WhatsApp Web
version, and the same table is mirrored to the console. Selectors with zero matches are
highlighted: fix them in `src/content/core/selectors.js`, adding the new selector to the
top of the fallback chain.

## Privacy

The full policy is in [PRIVACY.md](PRIVACY.md). In short:

- No developer servers, no account, no analytics, no telemetry. The only outbound
  request is the optional media proxy fetch to WhatsApp hosts you already use
  (`web.whatsapp.com` and `*.whatsapp.net`) when media caching is active; nothing is
  sent to the developer or any third-party analytics/advertising service.
- The message cache lives in an in-memory `Map`; with "Remember across reloads" it is
  copied to `chrome.storage.session`, which Chrome and Firefox keep in memory for the
  browser session and discard on close. It is never written to disk permanently.
- Permissions requested: `storage`, `unlimitedStorage` (so large per-chat background
  images and the bounded media cache are not rejected by the normal quota), plus scoped
  host permissions for the page and WhatsApp's media CDN:
  `https://web.whatsapp.com/*` and `https://*.whatsapp.net/*`. No `tabs`, `scripting`,
  `webRequest`, `history`, `bookmarks`, `clipboardRead` or broad `*.whatsapp.com`
  permission. The broad `tabs` permission is deliberately **not** requested: it would
  let the popup read the URL and title of every open tab, which is far more access than
  this extension needs. The page host permission is just enough to tell "this tab is
  not WhatsApp" apart from "WhatsApp is open but the extension was not re-injected", so
  the popup can give the right instruction instead of telling you to open a page you
  already have open. The CDN host permission exists only so the service worker can fetch
  media that the page itself is not allowed to read, and it is not exercised anywhere
  else.
- Settings use `storage.sync`, so they follow you between computers on the same profile
  (your browser vendor may sync them under its own terms). Background images live in
  `storage.local` (not synced) as data URLs, so they do not saturate the sync quota.
- Cached media is written to IndexedDB on the extension origin (owned by the service
  worker), not the page origin. By default it is evicted oldest-first past 100 files /
  100 MB / 30 days (configurable in the popup; age expiry can be disabled with 0), can be
  cleared on browser startup, and is removed by "Clear media cache" or "Reset everything";
  it never leaves the machine.

## Known limitations

- **This is not an official integration.** Cosmetic changes are harmless; using the
  extension to automate sending messages violates WhatsApp's terms and can get the
  account banned. This project exists for appearance only.
- **Chat identity prefers a JID, but falls back to the display name.** When a JID is
  available in the URL, attributes, legacy message `data-id` or the `model-storage`
  IndexedDB (the normal path on current clients, mapped from visible message ids or a
  unique chat name), backgrounds and recovery follow the contact across renames and two
  contacts with the same display name stay distinct. If IndexedDB is blocked/missing and
  no JID is exposed (e.g. a brand-new chat with no rendered messages), the header name
  is the last-resort fallback, so two such conversations can share a key. Recovery still
  refuses to cross keys, so this costs recall, never accuracy — a message is left
  unrestored rather than restored in the wrong conversation.
- **Selectors are the fragile part.** See the diagnostics above.
- **Recovery needs proof, and proof is not always available.** A deletion is recovered only
  when the notice can be tied to a remembered message by its id, or by taking the exact
  place it left in the message sequence. So a message deleted while its row was outside the
  rendered window, in a tab that was not open, or across a wholesale remount of the log
  (switching chats, for instance, replaces the whole list) is **not** recovered. A remount
  is *not* blind: when a notice comes back next to the same neighbours it left, a repair
  pass restores it even though its slot pairing was lost; only a notice whose neighbours
  are also gone (or whose slot is ambiguous) is left behind. That is the trade: the
  alternative is putting somebody else's message back in the conversation, and the notice
  stays visible with a "historical" count in the diagnostics so the gap is explainable.
- **Media recovery only covers what was seen.** Blob URLs are revoked on deletion, so
  anything not captured while it was on screen is gone for good. Media behind WhatsApp's
  CDN `https:` URLs is fetched through the service worker using the
  `https://*.whatsapp.net/*` host permission (and `https://web.whatsapp.com/*` for
  same-origin URLs), so it reads the same bytes WhatsApp itself gets, but only while
  those permissions are granted.
- Forcing the dark theme will conflict if you deliberately keep WhatsApp on a light
  theme; that is what the toggle is for.
- On Firefox a manual install is temporary.

## License

MIT. See [LICENSE](LICENSE).