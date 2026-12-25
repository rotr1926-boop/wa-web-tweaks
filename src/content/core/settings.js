/**
 * Settings storage wrapper for the content script.
 *
 * The schema and merge rules live in src/shared/defaults.js so the popup and this
 * script can never disagree about the shape of the config.
 */
(function (NS) {
  "use strict";

  const S = window.WAT_SHARED;

  function normalise(merged) {
    if (!merged || typeof merged !== "object") return S.clone(S.DEFAULTS);
    merged.backgrounds = S.sanitizeBackgrounds(merged.backgrounds);
    merged.media = S.sanitizeMedia(merged.media);
    merged.ui = S.sanitizeUi(merged.ui);
    if (merged.dark) merged.dark.custom = S.sanitizePaletteCustom(merged.dark.custom);
    return merged;
  }

  NS.settings = {
    KEY: S.STORAGE_KEY,
    DEFAULTS: S.DEFAULTS,
    merge: S.merge,
    clone: S.clone,
    getIn: S.getIn,
    setIn: S.setIn,

    async get() {
      try {
        const got = await chrome.storage.sync.get(S.STORAGE_KEY);
        return normalise(S.merge(S.DEFAULTS, got[S.STORAGE_KEY]));
      } catch (err) {
        NS.warn("settings read failed, falling back to defaults", err);
        return S.clone(S.DEFAULTS);
      }
    },

    /** set("dark.palette", "soft") */
    async set(path, value) {
      const current = await this.get();
      S.setIn(current, path, value);
      await chrome.storage.sync.set({ [S.STORAGE_KEY]: current });
      return current;
    },

    async replaceAll(obj) {
      const merged = normalise(S.merge(S.DEFAULTS, obj));
      await chrome.storage.sync.set({ [S.STORAGE_KEY]: merged });
      return merged;
    },

    async reset() {
      await chrome.storage.sync.remove(S.STORAGE_KEY);
      return S.clone(S.DEFAULTS);
    },

    onChange(cb) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "sync" || !changes[S.STORAGE_KEY]) return;
        try {
          cb(normalise(S.merge(S.DEFAULTS, changes[S.STORAGE_KEY].newValue)));
        } catch (err) {
          NS.warn("settings change handler failed", err);
        }
      });
    },
  };
})(window.WAT);