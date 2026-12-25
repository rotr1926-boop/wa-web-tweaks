/**
 * Feature: per-chat custom background.
 *
 * Each entry in settings.backgrounds.items is keyed by the conversation identity
 * from core/chat-identity.js (a JID when WhatsApp exposes one, otherwise the
 * contact display name). When you open a matching chat we paint the background on
 * WhatsApp's own wallpaper layer.
 *
 * Images live in chrome.storage.local, never sync: the sync quota is ~8KB per
 * value and images blow straight past it. Colours and gradients stay in sync so
 * they follow the user between machines.
 */
(function (NS) {
  "use strict";

  const SHARED = window.WAT_SHARED;
  const IMG_PREFIX = "watBg:";

  /**
   * Every WhatsApp wallpaper layer stacked in the pane besides the custom paint
   * host (#main): the doodle overlay (`conversation-background-*`, a masked
   * low-opacity texture), stock wallpaper image/thumbnail/dim layers, and the
   * legacy `data-asset-*` wallpapers of older builds.
   */
  const LAYER_SELECTOR =
    '[data-testid^="conversation-background"], ' +
    '[data-testid^="stock-wallpaper"], ' +
    "[data-asset-wallpaper], " +
    "[data-asset-chat-background-light], " +
    "[data-asset-chat-background-dark], " +
    "[data-asset-chat-background-beige], " +
    "[data-asset-chat-background]";

  /** CSS mapping for each image fit mode offered by the popup. */
  const FIT_CSS = {
    cover: { size: "cover", repeat: "no-repeat" },
    contain: { size: "contain", repeat: "no-repeat" },
    fill: { size: "100% 100%", repeat: "no-repeat" },
    tile: { size: "auto", repeat: "repeat" },
  };

  /** Cache of decoded image data URLs, so we don't hit storage every pass. */
  const imageCache = new Map();

  NS.bgStore = {
    async setImage(id, dataUrl) {
      const safe = SHARED.sanitizeImageDataUrl(dataUrl);
      if (!safe) return;
      imageCache.set(id, safe);
      await chrome.storage.local.set({ [IMG_PREFIX + id]: safe });
    },

    async getImage(id) {
      if (imageCache.has(id)) return imageCache.get(id);
      try {
        const got = await chrome.storage.local.get(IMG_PREFIX + id);
        const url = SHARED.sanitizeImageDataUrl(got[IMG_PREFIX + id]);
        if (url) imageCache.set(id, url);
        return url;
      } catch (_) {
        return null;
      }
    },

    async deleteImage(id) {
      imageCache.delete(id);
      try {
        await chrome.storage.local.remove(IMG_PREFIX + id);
      } catch (_) {
        /* ignore */
      }
    },

    /** Total bytes of stored images, surfaced in the popup. */
    async usage() {
      try {
        const all = await chrome.storage.local.get(null);
        let bytes = 0;
        for (const [k, v] of Object.entries(all)) {
          if (k.startsWith(IMG_PREFIX) && typeof v === "string") bytes += v.length;
        }
        return bytes;
      } catch (_) {
        return 0;
      }
    },
  };

  function isJidKey(value) {
    return (
      typeof value === "string" &&
      /@(?:c\.us|g\.us|s\.whatsapp\.net|newsletter|lid)$/i.test(value.trim())
    );
  }

  /**
   * Placeholder/state values that can never identify a chat on their own:
   * "__unknown__" is the anonymous fallback, "1"/"0"/"default"/UI chrome words
   * came from older builds that mis-keyed entries to a shared pane attribute.
   * A real description label ("Mario", "amore", ...) is still allowed for
   * legacy adoption, but these never act as unique chat keys.
   */
  const PLACEHOLDER_IDENTITY_RE =
    /^(?:__unknown__|__default__|default|none|null|undefined|true|false|on|off|yes|no|open|closed|loading|ready|main|panel|chat|chats|conversation|conversations|profile details|contact info|unnamed chat|chat senza nome|\d{1,3})$/i;

  function isPlaceholderIdentity(value) {
    const norm = NS.util.normaliseLabel(value);
    return !norm || PLACEHOLDER_IDENTITY_RE.test(norm);
  }

  function findItem(items, key) {
    if (!key || isPlaceholderIdentity(key)) return null;
    const byKey = items.find((i) => i.key === key && !isPlaceholderIdentity(i.key));
    if (byKey) return byKey;
    // Fall back to a normalised comparison so small naming differences match.
    const norm = NS.util.normaliseLabel(key);
    return (
      items.find(
        (i) => !isPlaceholderIdentity(i.key) && NS.util.normaliseLabel(i.key) === norm
      ) || null
    );
  }

  /**
   * Find the entry for a chat, including entries saved by older builds under
   * the contact's display name before the JID was available, and entries saved
   * by builds that mis-keyed the chat (e.g. a UI-state value like "default"
   * instead of the JID or name). Direct key matches always win; the legacy
   * fallback only adopts entries whose own key is not a JID and whose key OR
   * label matches the open conversation, so saving again re-keys the entry
   * to the correct identity.
   */
  function findForChat(items, chat) {
    if (!chat) return null;
    const direct = findItem(items, chat.key);
    if (direct) return direct;
    const norm = chat.label ? NS.util.normaliseLabel(chat.label) : "";
    if (!norm || isPlaceholderIdentity(norm)) return null;
    const legacy = items.find(
      (i) =>
        !isJidKey(i.key) &&
        !isPlaceholderIdentity(i.label) &&
        (NS.util.normaliseLabel(i.key) === norm ||
          NS.util.normaliseLabel(i.label) === norm)
    );
    return legacy || null;
  }

  /**
   * Which background wins for this chat, and where it came from.
   * A chat-specific entry (JID or legacy name) always beats the global default.
   */
  function resolveEntry(bg, chat) {
    if (!chat) return { item: null, source: null };
    /* A fallback/anonymous chat identity must never claim a per-chat entry
     * (including a stale one keyed "__unknown__"); only the global default is
     * safe there. */
    if (chat.source !== "fallback" && !isPlaceholderIdentity(chat.key)) {
      const direct = findItem(bg.items, chat.key);
      if (direct) return { item: direct, source: "chat" };
      const legacy = findForChat(bg.items, chat);
      if (legacy) return { item: legacy, source: "legacy" };
    }
    if (bg.default) return { item: bg.default, source: "default" };
    return { item: null, source: null };
  }

  function entryFor(bg, chat) {
    return resolveEntry(bg, chat).item;
  }

  const migratingLegacy = new Set();

  /**
   * A legacy entry matched by contact display name is re-keyed to the chat's
   * stable JID as soon as one is known, so two contacts with the same display
   * name can never keep sharing it: once the first chat adopts it the stored
   * key is a JID (excluded from label matching for the other chat).
   */
  function migrateLegacyEntry(item, chat) {
    if (!item || !chat || !chat.jid || isJidKey(item.key)) return;
    if (!NS.settings || typeof NS.settings.get !== "function" || typeof NS.settings.replaceAll !== "function") return;
    if (migratingLegacy.has(item.id)) return;
    migratingLegacy.add(item.id);
    const cleanup = () => migratingLegacy.delete(item.id);
    NS.settings
      .get()
      .then((current) => {
        if (!current || !current.backgrounds || !Array.isArray(current.backgrounds.items)) return;
        const idx = current.backgrounds.items.findIndex(
          (i) => i.id === item.id && !isJidKey(i.key)
        );
        if (idx < 0) return;
        const items = current.backgrounds.items.slice();
        items[idx] = Object.assign({}, items[idx], {
          key: chat.key,
          label: chat.label || items[idx].label,
        });
        const next = Object.assign({}, current, {
          backgrounds: Object.assign({}, current.backgrounds, { items }),
        });
        return NS.settings.replaceAll(next);
      })
      .then(cleanup, cleanup);
  }

  function clearBackground() {
    for (const node of Array.from(document.querySelectorAll("[data-wat-chat-bg]"))) {
      node.removeAttribute("data-wat-chat-bg");
      node.removeAttribute("data-wat-bg-wallpaper-off");
      node.removeAttribute("data-wat-bg-fx");
      node.style.removeProperty("--wat-bg-image");
      node.style.removeProperty("--wat-bg-color");
      node.style.removeProperty("--wat-bg-size");
      node.style.removeProperty("--wat-bg-repeat");
      node.style.removeProperty("--wat-bg-position");
      node.style.removeProperty("--wat-bg-filter");
      node.style.removeProperty("--wat-bg-scale");
    }
    for (const pane of Array.from(document.querySelectorAll("[data-wat-bg-pane]"))) {
      pane.removeAttribute("data-wat-bg-pane");
    }
    clearPending();
  }

  /** Strip the "image is loading" marker everywhere (no CSS rule uses it). */
  function clearPending() {
    for (const node of Array.from(document.querySelectorAll("[data-wat-bg-pending]"))) {
      node.removeAttribute("data-wat-bg-pending");
    }
  }

  /** The conversation pane root, used to scope wallpaper-layer suppression. */
  function paneRootFor(el) {
    try {
      if (typeof el.closest === "function") {
        const pane = el.closest("#main");
        if (pane) return pane;
      }
    } catch (_) {
      /* ignore */
    }
    return el.parentElement || null;
  }

  /**
   * SVG unsharp mask used when `sharpen` > 0. CSS filters have no native
   * sharpness, so the image is composited as `(1 + a) * source - a * blur`
   * through a hidden, zero-size SVG filter injected once into the page.
   */
  const SHARPEN_SVG_ID = "wat-bg-fx-svg";
  const SHARPEN_FILTER_ID = "wat-bg-sharpen";
  const SVG_NS = "http://www.w3.org/2000/svg";

  function ensureSharpenFilter(amount) {
    try {
      if (
        typeof document === "undefined" ||
        typeof document.createElementNS !== "function" ||
        typeof document.getElementById !== "function"
      ) {
        return false;
      }
      let svg = document.getElementById(SHARPEN_SVG_ID);
      if (!svg) {
        const root = document.documentElement || document.body;
        if (!root || typeof root.appendChild !== "function") return false;
        svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("id", SHARPEN_SVG_ID);
        svg.setAttribute("width", "0");
        svg.setAttribute("height", "0");
        svg.setAttribute("aria-hidden", "true");
        svg.setAttribute("focusable", "false");
        if (svg.style) {
          svg.style.position = "absolute";
          svg.style.width = "0";
          svg.style.height = "0";
          svg.style.overflow = "hidden";
          svg.style.pointerEvents = "none";
        }
        const filter = document.createElementNS(SVG_NS, "filter");
        filter.setAttribute("id", SHARPEN_FILTER_ID);
        filter.setAttribute("x", "-5%");
        filter.setAttribute("y", "-5%");
        filter.setAttribute("width", "110%");
        filter.setAttribute("height", "110%");
        filter.setAttribute("color-interpolation-filters", "sRGB");
        const blur = document.createElementNS(SVG_NS, "feGaussianBlur");
        blur.setAttribute("in", "SourceGraphic");
        blur.setAttribute("stdDeviation", "1.2");
        blur.setAttribute("result", "wat-sharpen-blur");
        const comp = document.createElementNS(SVG_NS, "feComposite");
        comp.setAttribute("in", "SourceGraphic");
        comp.setAttribute("in2", "wat-sharpen-blur");
        comp.setAttribute("operator", "arithmetic");
        comp.setAttribute("k1", "0");
        comp.setAttribute("k2", "2");
        comp.setAttribute("k3", "-1");
        comp.setAttribute("k4", "0");
        filter.appendChild(blur);
        filter.appendChild(comp);
        svg.appendChild(filter);
        root.appendChild(svg);
      }
      const comp =
        typeof svg.querySelector === "function"
          ? svg.querySelector("feComposite")
          : null;
      if (!comp) return false;
      const a = Math.max(0, Math.min(2, Number(amount) || 0));
      comp.setAttribute("k2", String(+(1 + a).toFixed(3)));
      comp.setAttribute("k3", String(-a));
      return true;
    } catch (_) {
      return false;
    }
  }

  /** Assemble the CSS filter list for an image entry (empty = no effects). */
  function buildBgFilter(clean) {
    const parts = [];
    if (clean.blur > 0) parts.push(`blur(${clean.blur}px)`);
    if (clean.brightness !== 1) parts.push(`brightness(${clean.brightness})`);
    if (clean.contrast !== 1) parts.push(`contrast(${clean.contrast})`);
    if (clean.saturate !== 1) parts.push(`saturate(${clean.saturate})`);
    if (clean.grayscale > 0) parts.push(`grayscale(${clean.grayscale})`);
    if (clean.sharpen > 0 && ensureSharpenFilter(clean.sharpen * 1.4)) {
      parts.push(`url("#${SHARPEN_FILTER_ID}")`);
    }
    return parts.join(" ");
  }

  function applyItem(el, item, dim, imageUrl) {
    const clean = SHARED.sanitizeBackgroundItem(item);
    if (!clean) return;
    const safeDim = SHARED.clampDim(dim);
    el.setAttribute("data-wat-chat-bg", "1");

    // In current WhatsApp Web the paint host IS `#main` (the conversation panel
    // wrapper), the real wallpaper container. The dedicated-layer marker is
    // reserved for older wallpaper-layer hosts: CSS uses it to hide sibling
    // media, which must never apply to #main (message images live in there).
    const dedicated =
      (el.id || "") !== "main" && String(el.tagName || "").toLowerCase() !== "main";
    if (dedicated) el.setAttribute("data-wat-bg-wallpaper-off", "1");

    // Mark the pane so CSS can hide every OTHER wallpaper layer inside it:
    // WhatsApp stacks several (doodle overlay, stock wallpaper image/thumbnail,
    // dim layer, legacy theme assets) and leaving one visible shows two
    // wallpapers at once. With #main as host this marks #main itself.
    const pane = paneRootFor(el);
    if (pane && typeof pane.setAttribute === "function") {
      pane.setAttribute("data-wat-bg-pane", "1");
    }

    // The image (if any) finished loading: the pending marker can go.
    el.removeAttribute("data-wat-bg-pending");

    const fit = FIT_CSS[clean.fit] || FIT_CSS.cover;
    el.style.setProperty("--wat-bg-size", fit.size);
    el.style.setProperty("--wat-bg-repeat", fit.repeat);
    el.style.setProperty("--wat-bg-position", clean.position || "center");

    const safeImage = SHARED.sanitizeImageDataUrl(imageUrl);
    if (clean.type === "image" && safeImage) {
      const veil =
        safeDim > 0
          ? `linear-gradient(rgba(0,0,0,${safeDim}), rgba(0,0,0,${safeDim}))`
          : null;
      const img = `url("${safeImage}")`;
      el.style.setProperty("--wat-bg-image", veil ? `${veil}, ${img}` : img);
      el.style.setProperty("--wat-bg-color", "#000000");

      const filter = buildBgFilter(clean);
      if (filter) {
        el.setAttribute("data-wat-bg-fx", "1");
        el.style.setProperty("--wat-bg-filter", filter);
        // Blur fades the edges of the image layer to transparent; scale it a
        // touch (more for stronger blur) so the pane never shows a soft border.
        const scale = clean.blur > 0 ? 1 + Math.min(0.12, clean.blur / 300) : 1;
        el.style.setProperty("--wat-bg-scale", String(+scale.toFixed(3)));
      } else {
        el.removeAttribute("data-wat-bg-fx");
        el.style.setProperty("--wat-bg-filter", "none");
        el.style.setProperty("--wat-bg-scale", "1");
      }
    } else if (clean.type === "gradient") {
      el.removeAttribute("data-wat-bg-fx");
      el.style.setProperty("--wat-bg-filter", "none");
      el.style.setProperty("--wat-bg-image", clean.value || "none");
      el.style.setProperty("--wat-bg-color", "#000000");
    } else {
      el.removeAttribute("data-wat-bg-fx");
      el.style.setProperty("--wat-bg-filter", "none");
      el.style.setProperty("--wat-bg-image", "none");
      el.style.setProperty("--wat-bg-color", clean.value || "#000000");
    }
  }

  NS.features.register("chat-background", {
    name: NS.i18n.t("feature_backgrounds_name", "Per-chat backgrounds"),
    description: NS.i18n.t(
      "feature_backgrounds_desc",
      "Custom colour, gradient or image for specific chats."
    ),

    apply(settings) {
      const bg = SHARED.sanitizeBackgrounds(settings.backgrounds);

      if (!bg.enabled) {
        clearBackground();
        return;
      }

      const chat = NS.chat.identify();
      const host = NS.S.pick(NS.S.chatBackground);

      if (!chat || !host) {
        clearBackground();
        return;
      }

      const resolved = resolveEntry(bg, chat);
      const item = resolved.item;

      if (!item) {
        clearBackground();
        return;
      }

      if (resolved.source === "legacy" && chat.jid) migrateLegacyEntry(item, chat);

      // Images need an async read; paint synchronously first, then refine.
      if (item.type === "image") {
        const cached = imageCache.get(item.id);
        if (cached) {
          applyItem(host, item, bg.dim, cached);
        } else {
          clearBackground();
          // Synchronous marker so a probe run in the same tick (the popup
          // asks right after pressing Update) reports "applying" instead of
          // "never set": the read from storage.local takes a full round trip,
          // on top of the debounced apply pass.
          host.setAttribute("data-wat-bg-pending", "1");
          NS.bgStore.getImage(item.id).then((url) => {
            if (url) {
              const still = NS.S.pick(NS.S.chatBackground);
              const now = NS.features.getSettings();
              const current = NS.chat.identify();
              if (still && now && current) {
                const fresh = SHARED.sanitizeBackgrounds(now.backgrounds);
                const freshItem = fresh.enabled ? entryFor(fresh, current) : null;
                if (freshItem && freshItem.id === item.id) {
                  applyItem(still, freshItem, fresh.dim, url);
                  return;
                }
              }
            }
            clearPending();
          });
        }
        return;
      }

      applyItem(host, item, bg.dim, null);
    },
  });

  NS.backgrounds = {
    /** Called by the popup after a config change. */
    async invalidate() {
      clearBackground();
      imageCache.clear();
      NS.watcher.requestApply("backgrounds-invalidate");
    },

    /**
     * Why a background is or is not showing.
     *
     * "I picked an image and nothing happened" has four unrelated causes (no chat
     * detected, the paint-target selector missed, the entry never saved, or the
     * image never reached storage), and they need completely different fixes. This
     * reports each precondition separately.
     */
    async probe() {
      const host = NS.S.pick(NS.S.chatBackground);
      const chat = NS.chat.identify();
      const bg = SHARED.sanitizeBackgrounds((NS.features.getSettings() || {}).backgrounds);
      const resolved = resolveEntry(bg, chat);
      const match = resolved.item;

      const applied = host ? host.getAttribute("data-wat-chat-bg") : null;
      const painted = applied === "1" || applied === "";
      // Read before the first await below: the report must describe the DOM
      // as of the moment the probe was called, not one storage round trip later.
      const paintPending = !!host && host.getAttribute("data-wat-bg-pending") === "1";
      const inlineImage = host
        ? host.style.getPropertyValue("--wat-bg-image").trim()
        : "";

      // How many of WhatsApp's own wallpaper layers (doodle overlay, stock
      // wallpaper image/thumbnail/dim, legacy assets) sit in this pane besides
      // the custom paint host. CSS suppresses all of them while a custom
      // background is active.
      let layersFound = 0;
      try {
        const nodes = Array.from(document.querySelectorAll(LAYER_SELECTOR));
        layersFound = nodes.filter((node) => node !== host).length;
      } catch (_) {
        layersFound = 0;
      }
      const layersHidden = painted ? layersFound : 0;

      // An inline url("data:...") can be megabytes long: report shape, not the payload.
      let imageShape = "none";
      if (inlineImage) {
        imageShape = inlineImage.startsWith("url(\"data:image/")
          ? `data-url (${Math.round(inlineImage.length / 1024)} KB)`
          : inlineImage.slice(0, 60) + (inlineImage.length > 60 ? "…" : "");
      }

      let storedBytes = 0;
      let storedOk = false;
      if (match && match.type === "image") {
        try {
          const got = await chrome.storage.local.get(IMG_PREFIX + match.id);
          const url = SHARED.sanitizeImageDataUrl(got[IMG_PREFIX + match.id]);
          storedOk = typeof url === "string" && url.length > 0;
          storedBytes = storedOk ? url.length : 0;
        } catch (_) {
          storedOk = false;
        }
      }

      const problems = [];
      if (!chat) {
        problems.push(
          NS.i18n.t(
            "content_bg_problem_no_chat",
            "No chat detected: the popup must press Detect on an open conversation."
          )
        );
      }
      if (!host) {
        problems.push(
          NS.i18n.t(
            "content_bg_problem_no_host",
            "Paint target not found: none of NS.S.chatBackground matched."
          )
        );
      }
      if (match && !painted && !paintPending) {
        problems.push(
          NS.i18n.t(
            "content_bg_problem_not_applied",
            "An entry exists for this chat but data-wat-chat-bg was never set."
          )
        );
      }
      if (match && match.type === "image" && !storedOk) {
        problems.push(
          NS.i18n.t(
            "content_bg_problem_no_image",
            "Image is not in chrome.storage.local under watBg:<id> — the save failed."
          )
        );
      }
      if (applied && !inlineImage) {
        problems.push(
          NS.i18n.t(
            "content_bg_problem_empty_css",
            "data-wat-chat-bg is set but --wat-bg-image is empty: applyItem ran but set no value."
          )
        );
      }

      return {
        chatKey: chat ? chat.key : null,
        chatLabel: chat ? chat.label : null,
        entryFound: !!match,
        entrySource: resolved.source,
        defaultUsed: resolved.source === "default",
        entryType: match ? match.type : null,
        entryId: match ? match.id : null,
        paintHostSelector: host ? NS.S.whichSelector(NS.S.chatBackground, host) : null,
        applied: painted,
        paintPending,
        layersFound,
        layersHidden,
        imageShape,
        imageInStorage: storedOk,
        storedKb: Math.round(storedBytes / 1024),
        problems,
      };
    },
  };
})(window.WAT);