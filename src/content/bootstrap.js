/**
 * Content-script entry point. Loaded last by the manifest so every core module and
 * every feature has already registered itself by the time this runs.
 *
 * Order of operations matters here:
 *   1. read settings (fast — storage.local/sync reads resolve in ~1ms)
 *   2. paint the root classes that gate the static CSS
 *   3. start the SPA watcher
 *   4. register the runtime message handlers the popup talks to
 */
(function (NS) {
  "use strict";

  let booted = false;

  function debugOn(settings) {
    NS.debugEnabled = !!settings.advanced.debug;
  }

  /** Wire up the popup <-> content script channel. */
  function registerMessaging() {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg.type !== "string") return false;
      NS.log("message:", msg.type);

      switch (msg.type) {
        case "ping":
          sendResponse({ ok: true, version: NS.VERSION });
          return false;

        case "diagnostics":
          try {
            sendResponse({ ok: true, report: NS.diagnostics.collect() });
          } catch (err) {
            sendResponse({ ok: false, error: String(err) });
          }
          return false;

        case "log-diagnostics":
          /* Deliberately does NOT call print(). The popup only needs the data, and
             console decoration is the part that can throw — which used to surface
             as a Chrome error dialog full of source instead of the report. */
          try {
            sendResponse({
              ok: true,
              report: NS.diagnostics.collect(),
              summary: NS.diagnostics.summary(),
            });
          } catch (err) {
            sendResponse({ ok: false, error: String(err) });
          }
          return false;

        case "console-diagnostics":
          /* Explicit opt-in, for when someone actually wants the console view. */
          try {
            sendResponse({ ok: true, report: NS.diagnostics.print() });
          } catch (err) {
            sendResponse({ ok: false, error: String(err) });
          }
          return false;

        case "diagnostics-summary":
          try {
            sendResponse({ ok: true, summary: NS.diagnostics.summary() });
          } catch (err) {
            sendResponse({ ok: false, error: String(err) });
          }
          return false;

        case "dark-probe":
          // Standalone probe so the popup can re-check the theme without pulling the
          // whole selector audit along.
          try {
            sendResponse({ ok: true, dark: NS.darkProbe ? NS.darkProbe() : null });
          } catch (err) {
            sendResponse({ ok: false, error: String(err) });
          }
          return false;

        case "backgrounds-probe":
          NS.backgrounds
            .probe()
            .then((report) => sendResponse({ ok: true, report }))
            .catch((err) => sendResponse({ ok: false, error: String(err) }));
          return true; // async response

        case "identify-chat":
          try {
            const chat = NS.chat.identifyAsync ? NS.chat.identifyAsync() : NS.chat.identify();
            if (chat && typeof chat.then === "function") {
              chat.then(
                (resolved) => sendResponse({ ok: true, chat: resolved }),
                (err) => sendResponse({ ok: false, error: String(err) })
              );
              return true; // async response
            }
            sendResponse({ ok: true, chat });
          } catch (err) {
            sendResponse({ ok: false, error: String(err) });
          }
          return false;

        case "deleted-list":
          /* Wrapped like the diagnostics cases: an unhandled throw here leaves the
             popup waiting on a reply that never comes, which reads as "the
             extension is unreachable" rather than as the bug it is. */
          try {
            sendResponse({
              ok: true,
              recovered: NS.deleted.list(),
              cached: NS.deleted.cachedCount(),
              stats: NS.deleted.stats(),
              asText: NS.deleted.asText(),
            });
          } catch (err) {
            sendResponse({ ok: false, error: String(err) });
          }
          return false;

        case "deleted-clear":
          try {
            NS.deleted.clear();
            sendResponse({ ok: true });
          } catch (err) {
            sendResponse({ ok: false, error: String(err) });
          }
          return false;

        case "media-clear":
          if (!NS.media) {
            sendResponse({ ok: false, error: "unavailable" });
            return false;
          }
          NS.media
            .clear()
            .then(() => sendResponse({ ok: true }))
            .catch((err) =>
              sendResponse({ ok: false, error: String((err && err.message) || err) })
            );
          return true; // async response

        case "backgrounds-usage":
          NS.bgStore
            .usage()
            .then((bytes) => sendResponse({ ok: true, bytes }))
            .catch((err) => sendResponse({ ok: false, error: String(err) }));
          return true; // async response

        case "reapply":
          try {
            NS.watcher.requestApply("popup-reapply");
            if (msg.invalidateBackgrounds && NS.backgrounds) NS.backgrounds.invalidate();
            sendResponse({ ok: true });
          } catch (err) {
            sendResponse({ ok: false, error: String(err) });
          }
          return false;

        default:
          return false;
      }
    });
  }

  async function boot() {
    if (booted) return;
    booted = true;

    /* Written before anything else can fail. Reloading the extension does not
       re-inject the content script into already-open tabs, so a tab can run an
       older build than the one on disk; without this stamp the two are
       indistinguishable from each other. Read it with:
         document.documentElement.getAttribute("data-wat-build") */
    document.documentElement.setAttribute("data-wat-build", NS.BUILD || "?");

    // Registered synchronously, before the first await. The popup can query this
    // tab while WhatsApp Web is still booting, and an early listener means the
    // reply comes back even before features have finished initialising.
    registerMessaging();

    const settings = await NS.settings.get();
    debugOn(settings);

    await NS.features.initAll(settings);

    // First paint before WhatsApp renders, so there is no unstyled flash.
    NS.features.applyAll(settings);

    NS.watcher.start();

    // Re-apply when settings change from the popup. The registry must be told
    // about the new object before the debounced pass runs, because that pass
    // reads NS.features.getSettings().
    NS.settings.onChange((next) => {
      debugOn(next);
      NS.features.refresh(next);
      NS.watcher.requestApply("settings-change");
    });

    // Re-apply when the React app is rebuilt from scratch (logout / account switch).
    NS.watcher.onRemount(() => {
      NS.features.applyAll(NS.features.getSettings());
    });

    NS.log(
      `booted ${NS.VERSION} on ${NS.diagnostics.waVersion() || "WhatsApp Web"}` +
        ` — observer ${NS.watcher.isRunning() ? "running" : "not running"}`
    );
  }

  // document_start: the DOM may be empty, but documentElement always exists.
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }

  NS.boot = boot;
})(window.WAT);