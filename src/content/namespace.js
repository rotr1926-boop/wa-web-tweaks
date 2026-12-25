/**
 * WA Web Tweaks — single global namespace.
 *
 * Content scripts in Manifest V3 cannot use ES module imports, so every file
 * attaches itself to this namespace and the manifest `js` array defines load
 * order. No bundler needed.
 */
window.WAT = window.WAT || {};

(function (NS) {
  "use strict";

  /* Read the version from the manifest so the page and the popup cannot drift
     apart after a release. Fall back to the last packaged version when the
     content script is loaded by a test harness without a manifest. */
  let version = "0.5.0";
  try {
    version = chrome.runtime.getManifest().version || version;
  } catch (_) {
    /* not running as an extension */
  }
  NS.VERSION = version;
  /**
   * Bumped on every packaged build.
   *
   * Version alone is useless here: it never changes during development, so a stale
   * content script and a fresh one both report the same version. This stamp is what
   * makes "did my reload actually take?" answerable from inside the page.
   */
  NS.BUILD = "2026-12-25a";
  NS.APP_ID = "wa-web-tweaks";

  /* Localisation helper (shared/i18n.js). The fallback keeps unit tests and
     pages loaded without the extension i18n API working with English. */
  NS.i18n = window.WAT_I18N || {
    getMessage() {
      return "";
    },
    t(key, fallback, substitutions) {
      let out = fallback === undefined || fallback === null ? key : fallback;
      if (typeof out !== "string") return key;
      if (substitutions !== undefined && substitutions !== null) {
        const args = Array.isArray(substitutions) ? substitutions : [substitutions];
        out = out.replace(/\$(\d+)/g, (m, n) => {
          const value = args[Number(n) - 1];
          return value === undefined ? m : String(value);
        });
      }
      return out;
    },
  };

  /** Marker class we put on <html> when the OLED theme is active. */
  NS.ROOT_CLASS = "wat-oled-dark";

  /** Shared no-op logger that stays quiet unless debug mode is on. */
  NS.log = function (...args) {
    if (NS.debugEnabled) {
      console.log("%c[WA Web Tweaks]", "color:#25d366;font-weight:bold", ...args);
    }
  };

  NS.warn = function (...args) {
    /* Error/DOMException objects survive badly when pasted ("[object DOMException]"
       is useless). Flatten the informative bits into the message line so a report
       pasted from the console actually names the exception. */
    const parts = args.map((a) => {
      if (a && typeof a === "object" && typeof a.name === "string" && typeof a.message === "string") {
        return `${a.name}: ${a.message}${a.stack ? " — " + a.stack : ""}`;
      }
      return typeof a === "string" ? a : String(a);
    });
    console.warn("[WA Web Tweaks]", ...parts);
  };
})(window.WAT);