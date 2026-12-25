/**
 * Small layout preferences. Pure class toggling — everything visual lives in
 * layout.css so it stays inspectable in one place.
 */
(function (NS) {
  "use strict";

  const util = NS.util;
  let autoBlurEnabled = false;
  let listenersBound = false;

  function documentHasFocus() {
    try {
      return typeof document.hasFocus !== "function" || document.hasFocus();
    } catch (_) {
      return true;
    }
  }

  function isWindowBlurred() {
    try {
      if (document.visibilityState === "hidden") return true;
    } catch (_) {
      /* ignore */
    }
    return !documentHasFocus();
  }

  let windowBlurred = isWindowBlurred();

  function syncAutoBlur() {
    util.setClass(
      document.documentElement,
      "wat-auto-blur",
      autoBlurEnabled && windowBlurred
    );
  }

  /**
   * Track whether this browser window/tab is in the background. The listeners
   * are installed once; changing the setting only flips `autoBlurEnabled` and
   * re-evaluates the class, so toggling never accumulates handlers.
   */
  function bindAutoBlur() {
    if (listenersBound) return;
    listenersBound = true;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("blur", () => {
        windowBlurred = true;
        syncAutoBlur();
      });
      window.addEventListener("focus", () => {
        windowBlurred = false;
        syncAutoBlur();
      });
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", () => {
        windowBlurred = isWindowBlurred();
        syncAutoBlur();
      });
    }
  }

  NS.features.register("layout", {
    name: NS.i18n.t("feature_layout_name", "Layout"),
    enabledBy: () => true,

    init() {
      windowBlurred = isWindowBlurred();
      bindAutoBlur();
    },

    apply(settings) {
      const root = document.documentElement;
      const ui = (settings && settings.ui) || {};
      util.setClass(root, "wat-compact-list", !!ui.compactList);
      util.setClass(root, "wat-wide-panel", !!ui.widePanel);
      util.setClass(root, "wat-no-read-receipts", !!ui.hideReadReceipts);
      util.setClass(root, "wat-blur-media", !!ui.blurMedia);
      util.setClass(root, "wat-blur-chat-list", !!ui.blurChatList);
      util.setClass(root, "wat-hide-avatars", !!ui.hideAvatars);
      util.setClass(root, "wat-privacy-mode", !!ui.privacyMode);

      autoBlurEnabled = !!ui.autoBlurOnBlur;
      syncAutoBlur();

      const size = Number(ui.fontSize) || 0;
      const sized = size >= 12 && size <= 22;
      util.setClass(root, "wat-chat-font", sized);
      if (sized) root.style.setProperty("--wat-chat-font-size", size + "px");
      else root.style.removeProperty("--wat-chat-font-size");

      const spacing = Number(ui.messageSpacing) || 0;
      const spaced = spacing > 0 && spacing <= 16;
      util.setClass(root, "wat-message-spacing", spaced);
      if (spaced) root.style.setProperty("--wat-message-spacing", spacing + "px");
      else root.style.removeProperty("--wat-message-spacing");

      const width = Number(ui.bubbleWidth) || 0;
      const sizedBubble = width >= 45 && width <= 100;
      util.setClass(root, "wat-bubble-width", sizedBubble);
      if (sizedBubble) root.style.setProperty("--wat-bubble-width", width + "%");
      else root.style.removeProperty("--wat-bubble-width");
    },
  });
})(window.WAT);
