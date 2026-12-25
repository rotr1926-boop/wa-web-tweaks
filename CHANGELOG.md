# Changelog

All notable changes to WA Web Tweaks are documented here. The project follows
semantic versioning for the extension manifest version.

## Unreleased

### Added

- **Wallpaper image adaptation: more fit modes and position anchor.** Background
  images (and gradients) can now use **Cover** (fill, crop edges), **Contain** (show
  the whole image), **Stretch** (fill, may distort) or **Tile** (repeat at natural
  size), plus a **position anchor** (Center, Top, Bottom, Left, Right, and the four
  corners) to choose which part of the image survives cropping.
- **Image effects.** A collapsible effects panel in both wallpaper editors controls
  **Blur** (0–20 px), **Brightness**, **Contrast**, **Saturation**, **Grayscale** and
  **Sharpness**, with live value labels and a Reset effects button. Effects are stored
  per background entry, sanitised/clamped like the rest of the schema and applied as a
  CSS filter on a full-bleed `#main::before` layer behind the conversation UI (text and
  bubbles stay crisp); sharpness uses an injected SVG unsharp-mask filter.
- **Settings search bar.** The popup header now has a search field that filters rows,
  configured wallpaper entries and groups by text (case/accent-insensitive), opens
  collapsed sections and reveals matching settings hidden by the current type/gate,
  hides empty groups, reports "No matching settings." and clears with Escape or ✕.
- **Custom dark palette.** The Palette selector now offers **Custom colours…** in
  addition to OLED black and Soft black. Six colour pickers set the background,
  surfaces, text, accent, own-message bubble and other-message bubble colours
  (`dark.custom`), with one-click Red, Blue, Purple, Amber and Green presets for a
  ready-made red/blue/any-colour theme. `oled-dark.js` writes the colours (plus RGB
  triplets and an automatic on-accent contrast colour) as `--wat-p-*` properties and
  `oled-dark.css` maps WhatsApp's legacy and WDS tokens onto them, deriving hover,
  border and dim shades via `color-mix()`. A custom palette owns the bubble colours,
  so Pure black bubbles is hidden and not applied while it is active.
- **Clearer wallpaper labels.** The section is now **Chat wallpaper** with **Custom
  chat wallpapers**, **Wallpaper for all chats (default fallback)**, **Wallpaper for
  the current chat**, **Image fit**, **Image position** and **Configured wallpapers**,
  with updated hints (IT and EN).

### Changed

- **Refreshed deleted-message recovery design.** Recovered messages are now compact
  red-tinted cards aligned with the side of the conversation (incoming left, outgoing
  right) instead of a full-width banner. Each card has a rounded pill header with a
  small recovery icon and the "deleted message" label, the original chat/time metadata
  beside it, readable message text, and restyled media/actions, with matching light,
  dark/OLED and custom-palette variants.

### Bug fixes

- **Per-chat wallpapers are keyed to a unique chat JID and no longer leak to other
  chats — even when two contacts share the same name.** Current WhatsApp Web strips
  JIDs from the DOM (message `data-id` is a bare message id), so chat identity now
  resolves the chat's real JID (phone number `@c.us`, privacy `@lid` or group `@g.us`)
  from the `model-storage` IndexedDB (`message` keys `false_<chatJid>_<msgId>`, plus
  unique chat-store name matching as a fast path). Two contacts saved with the same
  display name therefore get different keys and separate wallpapers; a legacy
  name-keyed entry is matched only for its label and is automatically re-keyed to the
  JID once adopted. Pane state flags such as `data-chat-open="1"` and static header
  chrome labels such as "Profile details" are never used as chat keys, and placeholder
  identities (`1`, `default`, `__unknown__`, "Profile details", …) are rejected for
  direct matching and legacy adoption. Anonymous fallback chats receive only the global
  default background.
- **Video player seek bar no longer shows a grey block.** The dark-theme input rule
  forced `background-color` on every `<input>`, including the native
  `<input type="range">` used by the video progress bar, painting a large grey
  rectangle under it. Text-like inputs keep the surface background; range, checkbox,
  radio, button, file and colour inputs are left to native/WhatsApp styling.

- **Compact chat list and Hide profile photos work on current WhatsApp Web.** The chat
  list container was renamed from `#side` to `#pane-side` and its rows are now
  virtualized FlatList rows (`role="row"` / `data-testid="list-item-N"`) with inline
  height + `translateY` offsets. All sidebar rules now match both IDs; compact mode
  scales the rows with the individual CSS `scale` property (top-left origin, width
  compensated by `1 / 0.82`), which multiplies with the inline translateY offset so
  rows stay aligned while text/padding shrink. The legacy non-virtualized `#side`
  rules (which forced `#side img` to 32px) are now guarded with
  `#side:not(:has(#pane-side))` so they no longer shrink every avatar inside its
  circular frame. Compact mode enlarges only the outer avatar wrapper by `1 / 0.82`
  (targeted via its inline `--x-width`/`--x-height`, never an inner squircle wrapper)
  and forces the avatar `<img>` to `width/height: 100%` of that wrapper, because
  WhatsApp keeps the image at its original 48px size — otherwise the photo rendered
  39px inside a 48px circular frame, leaving the dark crescent seen in compact mode.
  **Wide conversation panel** now targets the current layout too: the sidebar pane
  (direct parent of `#side`, a 30% column capped at 566px) is narrowed to 24% (max
  380px), giving the extra space to the conversation pane; the legacy `#grid` rule
  remains. Hide profile photos covers the `<img>` avatars in `#pane-side` and the
  `[data-testid="conversation-header-avatar"]` header avatar; dark theme sidebar
  background/search-input rules and round avatars follow the same `#pane-side` update.
- **No more green glow on the right of your own message on hover.** WhatsApp's hover
  glow and state layers read `--WDS-systems-bubble-surface-outgoing-RGB` and the
  message-bubble state-layer tokens, not the hex surface token the dark theme already
  blackened. The RGB triplets and state layers are now overridden too: with black
  bubbles they are `0, 0, 0` / transparent, so hovering an own message shows a black
  (invisible) effect instead of green.
- **"Two wallpapers at once": a chat entry keyed `"default"` collided with the global
  default.** WhatsApp stamps UI-state attributes (chat theme, wallpaper) on the
  conversation pane; the chat-identity fallback accepted their values, so a chat
  without an exposed JID was keyed to the literal string `default`. Its wallpaper then
  matched every such chat and appeared next to the configured global default as a
  second wallpaper. UI-state attribute names, generic values (`default`, `main`,
  `light`/`dark`, …) and wallpaper-asset values (`default_chat_wallpaper`, …) are now
  rejected as chat keys. Entries already saved under such keys are adopted by their
  label, and saving again from the popup re-keys them to the correct chat identity.
- **Custom wallpapers now paint on the real wallpaper container (`#main`), not on the
  doodle overlay.** Current WhatsApp Web renders `[data-testid="conversation-background-
  …"]` as a masked, ~10%-opacity doodle texture (inline `mask-image`), so painting the
  chosen image there showed only faint doodle-shaped cut-outs — the "wallpaper doesn't
  apply" bug — while the doodle stayed visible. `#main` (`data-testid=
  "conversation-panel-wrapper"`) is the actual wallpaper container; the custom image,
  colour or gradient now paints there. Every WhatsApp wallpaper layer inside the pane
  (the masked `conversation-background-*` overlay, `stock-wallpaper-image`,
  `stock-wallpaper-thumbnail`, `stock-wallpaper-dim`, legacy `data-asset-*` layers) is
  hidden while a custom background is active, and the popup background report's
  `layers` line shows how many extra layers were found and hidden. The same selectors
  now make **Remove doodle wallpaper** work again on current WhatsApp Web.
- **The background report no longer claims "data-wat-chat-bg was never set" while an
  image is loading.** The report is requested right after pressing Update, before the
  debounced apply pass and the `storage.local` image read finish. The paint host now
  carries a pending marker during that read, the report shows `painted   applying…`
  instead of a false warning, and the popup refreshes the report once the paint lands
  instead of sticking on a misleading message.
- **Image file pickers no longer lose their selection in the action popup.** On
  platforms where opening the native file dialog closes the popup, choosing a wallpaper
  image (per-chat or global default) or an imported backup never reached the change
  handler. Those buttons now open the picker in a small persistent extension window with
  the matching editor focused, so the chosen image is processed and can be applied.
  The persistent window also locates the WhatsApp tab across browser windows.

## 0.5.0 — 2026-12-25

### Features

- **Global default background.** Chats without their own background can now show a
  shared fallback configured in the popup (`backgrounds.default`, fixed metadata id
  `default` / key `__default__`, image stored as `watBg:default`). A chat-specific entry
  always wins; legacy display-name entries still fall back correctly. The default editor
  supports colour, gradient, image and none, and the popup background list shows the
  default row separately. Removing the open chat's background removes the matched entry
  by id, including legacy label-matched entries, and async image re-validation checks a
  fresh entry by id.
- **Privacy mode and auto-blur.** `ui.privacyMode` blurs the whole app until turned off
  (shortcut `Alt+Shift+P`), and `ui.autoBlurOnBlur` applies the same blur only while the
  browser window or tab is unfocused, driven by `blur`/`focus` and
  `visibilitychange` events.
- **Conversation density.** `ui.messageSpacing` (0–16 px extra vertical gap between
  message rows) and `ui.bubbleWidth` (0 or 45–100% maximum bubble width) are configurable
  in the popup; 0 keeps WhatsApp's own layout.
- **Media cache limits and expiry.** `media.maxFiles` (1–5000), `media.maxBytes`
  (popup offers 50 MB–2 GB; clamped to 1 MB–4 GB), `media.maxAgeDays`
  (0–3650; default 30; 0 disables age expiry) and
  `media.clearOnStartup` (default false) are configurable in the popup. The worker prunes
  oldest-first by age, file count and total size when media is written, on popup prune
  requests, and during `chrome.runtime.onStartup` maintenance; with `clearOnStartup` it
  empties the media store at browser startup instead.
- **Stable chat identity via JID.** `chat-identity.js` now resolves the open conversation
  in priority order: JID in the URL, JID-bearing `data-*` attributes on the pane or
  header/contact nodes, JID embedded in message `data-id` values
  (`false_<jid>_…` / `true_<jid>_…`), non-JID chat `data-*` attribute, then the header
  display name. Backgrounds and deleted-message recovery share JID keys, and legacy
  display-name keys are matched/migrated when the chat is detected; `NS.chat.isJid` is
  exported for shared checks.
- **Restored Image dimming control** in the popup for `backgrounds.dim`, using the
  existing locale strings.

### Architecture and hardening

- **Chunked media transfer.** Runtime messages carry at most 512 KB of base64
  (`MEDIA_CHUNK_CHARS`). Larger media uploads use `wat-media-put-begin`,
  `wat-media-put-chunk` and `wat-media-put-abort`, with validated upload ids, chunk
  indexes/lengths, a 60-second upload TTL and at most four in-flight uploads. Chunked
  records are stored in the `chunks` store of the worker's IndexedDB database (schema
  version 2) with a 48 MB base64 data cap; reads use `wat-media-get-chunk` while
  `wat-media-get` returns metadata for chunked records. Small legacy
  `wat-media-put`/`wat-media-get` records remain supported, and the 32 MB per-response
  fetch cap is unchanged.
- **Shared schema sanitisation.** Added `sanitizeMedia`, `sanitizeUi` and
  `sanitizeDefaultBackground` in `defaults.js`; defaults and imported/stored values are
  clamped consistently across popup, content script and worker. The global default is
  excluded from the per-chat item list and validated with the same background rules;
  per-chat items stay de-duplicated by id.
- **Clear semantics preserved.** Text-cache clear resets recovered text and session
  state; media-cache clear revokes page-side object URLs and clears the worker store;
  reset clears both.
- **Backgrounds.probe** reports default/legacy resolution (`entrySource`,
  `defaultUsed`, `entryId`, `applied`, `problems`), and migrated non-JID deleted-message
  cache and restored-notice keys move to the JID on each recovery pass.

### Tests, tooling and packaging

- **Real-browser smoke test** (`tools/browser-smoke.mjs`). Dependency-free Node client
  over Chromium/Chrome `--remote-debugging-pipe` (no WebSocket or npm dependencies). It
  launches a temporary headless profile with the unpacked extension, intercepts
  `https://web.whatsapp.com/*` via CDP Fetch with a local fixture (no network or account),
  and checks popup controls and storage reload, content-script injection, computed
  privacy/density CSS, JID identity, auto-blur, default background fallback,
  deleted-message recovery, live settings propagation and the worker's chunked media
  store round-trip/prune/clear. It skips cleanly when no browser is found unless
  `--require-browser` is passed, accepts `--browser <path>` or `WAT_BROWSER`/`CHROME_BIN`/
  `CHROMIUM_BIN`, and removes its temporary profile.
- `tools/hardening.test.mjs` now covers media/ui/default-background schema and
  sanitisation, chunked content upload/read abort paths, chunked worker IndexedDB
  upload/read/prune/startup maintenance with an in-memory fake, JID chat identity and
  legacy migration, default/legacy background resolution and probing, and popup media
  limits/prune/default-background editor behaviour.
- `package.json` adds `npm run smoke` and runs the browser smoke as part of
  `npm run check`; CI runs `node tools/browser-smoke.mjs --require-browser`. README and
  PRIVACY were updated for the new features, limits and tooling.
- **GitHub-first distribution.** Release ZIPs are published as GitHub Releases (no
  browser-store listing) by the tag-driven `.github/workflows/release.yml`, which
  verifies the tag matches `manifest.json`, runs the checks/tests/smoke and attaches
  both Chrome and Firefox archives. `check-syntax.mjs` now verifies that `manifest.json`,
  `package.json` and the content-script fallback versions stay in sync, and packaging
  wording/comments moved from store-ready to release-ready. README installation and
  update instructions now start from GitHub releases.
- CI and Release workflows download Chrome for Testing for the real-browser smoke step
  (branded Google Chrome blocks `--load-extension` on extension pages), and a failed
  smoke timeout now reports the page URL/body plus an actionable hint when an extension
  page hits `chrome-error://`.

## 0.4.0 — 2026-12-24

### Security and privacy

- **Media cache moved to the extension origin.** It now lives in an IndexedDB
  database owned by the background service worker instead of on
  `web.whatsapp.com`, so WhatsApp's own page scripts can no longer read cached
  photos, audio or video. Content scripts talk to the worker through dedicated
  media-store messages.
- **Host permissions narrowed** to `https://web.whatsapp.com/*` and
  `https://*.whatsapp.net/*`; the unnecessary `https://*.whatsapp.com/*`
  permission was removed. The media proxy validates the same allowlist,
  checks the final redirect target, and caps a single response at 32 MB.
- **Dead click handler removed** from the service worker (`default_popup` means
  `action.onClicked` could never fire).
- **Media fetch allowlist enforced end-to-end.** The content-script media reader
  now rejects non-allowlisted schemes and hosts instead of falling back to a
  credentialed direct fetch. Only HTTPS `web.whatsapp.com` and `*.whatsapp.net`
  are accepted, direct fallback is restricted to `https://web.whatsapp.com/`, and
  the 32 MB cap applies to every path. The worker validates the final response
  protocol, host and redirect target and cancels rejected response bodies.
- **Background validation hardened.** Stored, imported and rendered backgrounds
  are sanitized against a strict gradient/colour/raster-data-URL allowlist,
  dimensions clamped to 0–0.8, and malformed entries dropped, preventing CSS or
  remote-URL injection through backups or storage.
- **Popup media cache controls.** Deleted-message recovery now exposes the
  `cacheMedia` toggle, shows cached media file count and size, offers a separate
  media-cache clear action, and removes the session text cache when persistence
  is turned off.
- Added a store-ready **PRIVACY.md** matching the actual local storage layout
  and network behaviour.

### Architecture

- **Deleted-message recovery split into focused modules** under
  `src/content/features/deleted/`:
  - `text.js` — multilingual notice wording, moderation detection, text
    cleaning and custom pattern handling.
  - `rows.js` — row identity, direction, text, sequence and slot helpers.
  - `render.js` — recovered-block rendering, media rendering and DOM repair.
  - `indicator.js` — header indicator.
  - `store.js` — session-only text cache persistence.
- **Popup split into sections**: `core.js` (shared state and helpers),
  `deleted.js`, `backgrounds.js`, `advanced.js`, and `popup.js` (control binding
  and initialisation), loaded in order from `popup.html`.
- Removed unused `util`/`S` aliases and fixed indentation in the split
  recovery modules and content namespace.

### Packaging, tests and localisation

- Chrome and Firefox builds are now separate: `manifest.json` is Chrome-clean
  (no `browser_specific_settings`), while the Firefox build injects a real gecko
  GUID, minimum version, data-collection declaration and an event-page
  background manifest compatible with Firefox MV3.
- `tools/package-zip.mjs` ships only runtime files (manifest, LICENSE, `src/`,
  `_locales/`) and supports `--target chrome|firefox|all`; docs, tests and
  build tooling no longer end up in store zips.
- Added `package.json` scripts (no dependencies), `tools/check-syntax.mjs`
  (JS/JSON syntax, manifest and page-asset references, Chrome-compatible
  manifest keys, `_locales` key/placeholder parity and referenced/unused key
  checks), `tools/hardening.test.mjs` (media allowlist/caps, background
  sanitisation and popup media controls) and a GitHub Actions CI workflow that
  runs checks, tests and both builds.
- Added English and Italian UI localisation via `_locales` (`default_locale:
  en`), covering the manifest, popup, welcome page and content-script visible
  labels.
- Added a changelog and privacy policy.

## 0.3.0 — 2026-10-30

- Baseline release described by the original README: OLED dark mode, deleted
  message recovery with text and media, per-chat backgrounds, privacy blur,
  persistent last seen, layout tweaks, backups, shortcuts and diagnostics.
