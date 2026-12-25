/** Localise the page and fill in the version number from the manifest. */
(function () {
  "use strict";

  if (window.WAT_I18N) window.WAT_I18N.localizePage();

  function show() {
    const el = document.getElementById("ver");
    if (!el) return;
    try {
      const v = chrome.runtime.getManifest().version;
      el.textContent = v;
      const params = new URLSearchParams(location.search);
      if (params.get("v") && params.get("v") !== v) {
        el.textContent = `${params.get("v")} → ${v}`;
      }
    } catch (_) {
      el.textContent = "?";
    }
  }

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getManifest) show();
  else document.addEventListener("DOMContentLoaded", show);
})();
