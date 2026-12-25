/**
 * Tiny localisation helper shared by extension pages and content scripts.
 *
 * Messages live in `_locales/<lang>/messages.json` (English is the default
 * locale, Italian is the other translation). Every call passes an English
 * fallback so the source stays readable and unit tests that run without the
 * extension `chrome.i18n` API still get sensible strings.
 */
(function (root) {
  "use strict";

  function api() {
    try {
      if (typeof chrome !== "undefined" && chrome.i18n && typeof chrome.i18n.getMessage === "function") {
        return chrome.i18n;
      }
    } catch (_) {
      /* not running as an extension */
    }
    return null;
  }

  function getMessage(key, substitutions) {
    const i18nApi = api();
    if (!i18nApi || typeof key !== "string" || !key) return "";
    try {
      const args =
        substitutions === undefined || substitutions === null
          ? undefined
          : Array.isArray(substitutions)
            ? substitutions.map((s) => String(s))
            : [String(substitutions)];
      return i18nApi.getMessage(key, args) || "";
    } catch (_) {
      return "";
    }
  }

  function interpolate(template, substitutions) {
    if (!substitutions) return template;
    const args = Array.isArray(substitutions) ? substitutions.map((s) => String(s)) : [String(substitutions)];
    return template.replace(/\$(\d+)/g, (match, num) => {
      const value = args[Number(num) - 1];
      return value === undefined ? match : value;
    });
  }

  /**
   * Translate `key`. Returns the localized message when the browser provides
   * one, otherwise `fallback` (with `$1`-style placeholders filled in).
   */
  function t(key, fallback, substitutions) {
    const msg = getMessage(key, substitutions);
    if (msg) return msg;
    if (fallback === undefined || fallback === null) return key;
    return interpolate(fallback, substitutions);
  }

  /** Translate static markup: data-i18n, data-i18n-html, data-i18n-title, etc. */
  function localizePage(scope) {
    if (typeof document === "undefined") return scope || null;
    const container = scope || document;
    const apply = (selector, attr) => {
      const nodes = container.querySelectorAll ? container.querySelectorAll(selector) : [];
      for (const el of nodes) {
        const key = el.getAttribute(attr);
        if (!key) continue;
        const msg = getMessage(key);
        if (!msg) continue;
        if (attr === "data-i18n") el.textContent = msg;
        else if (attr === "data-i18n-html") el.innerHTML = msg;
        else if (attr === "data-i18n-title") el.title = msg;
        else if (attr === "data-i18n-placeholder") el.placeholder = msg;
        else if (attr === "data-i18n-aria-label") el.setAttribute("aria-label", msg);
      }
    };
    apply("[data-i18n]", "data-i18n");
    apply("[data-i18n-html]", "data-i18n-html");
    apply("[data-i18n-title]", "data-i18n-title");
    apply("[data-i18n-placeholder]", "data-i18n-placeholder");
    apply("[data-i18n-aria-label]", "data-i18n-aria-label");
    const lang = getMessage("ui_lang");
    if (lang && document.documentElement) document.documentElement.lang = lang;
    return container;
  }

  root.WAT_I18N = { t, getMessage, localizePage };
})(typeof window !== "undefined" ? window : self);
