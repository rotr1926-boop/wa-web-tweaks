/**
 * Shared settings schema.
 *
 * Loaded as a plain classic script by BOTH the content script (via the manifest
 * `js` array) and the popup (via a <script> tag). It cannot be an ES module
 * because Manifest V3 content scripts do not support `import`, and duplicating the
 * defaults in two places would guarantee they drift apart.
 *
 * Anything new that the UI can change must be added here.
 */
(function (root) {
  "use strict";

  const STORAGE_KEY = "settings";

  const DEFAULTS = {
    version: 1,

    dark: {
      enabled: true,
      /**
       * 'oled' = true #000 surfaces, 'soft' = #0a0a0a, 'custom' = user-picked
       * colours from `dark.custom` (e.g. a red or blue theme).
       */
      palette: "oled",
      /** Colours used when dark.palette === "custom". */
      custom: {
        bg: "#000000",
        surface: "#0d0d0d",
        text: "#e4e4e4",
        accent: "#25d366",
        bubbleOut: "#0a4d40",
        bubbleIn: "#0d0d0d",
      },
      /**
       * Force WhatsApp's own dark theme on (the `dark` class on <html>/<body> and on
       * every `.color-refresh` wrapper, plus data-theme). WhatsApp only paints its
       * dark palette when this flag is set, so the token overrides above do nothing
       * without it. Turn this off if you prefer to pick the theme yourself in
       * WhatsApp → Settings → Theme.
       */
      forceDarkTheme: true,
      /** True-black message bubbles. On by default: the alternative keeps outgoing
       *  bubbles dark green, which is the one place colour survives the theme. */
      blackBubbles: true,
      /** Hide WhatsApp's own doodle wallpaper. */
      removeWallpaper: true,
      roundAvatars: true,
    },

    deleted: {
      enabled: false,
      /** Skip messages you deleted yourself — you meant those. */
      onlyIncoming: true,
      /** Keep the cache across reloads via storage.session (memory only). */
      persistInSession: true,
      /** Escape hatch for languages this build has no phrase for. */
      customPattern: "",
      /** Upper bound on the in-memory cache. */
      maxCached: 2000,
      /**
       * Also keep the photo/audio/video bytes of messages you have seen.
       * Must be on while browsing: WhatsApp revokes the blob URL on delete, so
       * media that was never captured cannot be recovered afterwards.
       */
      cacheMedia: true,
    },

    /** Media byte cache (IndexedDB), evicted oldest-first past these limits. */
    media: {
      maxFiles: 100,
      maxBytes: 104857600,
      /** Maximum age in days; 0 keeps entries until the count/size limits evict them. */
      maxAgeDays: 30,
      /** Empty the media cache when the browser profile starts. */
      clearOnStartup: false,
    },

    backgrounds: {
      enabled: true,
      /** Black veil over custom images, 0–0.8, so bubble text stays readable. */
      dim: 0.35,
      /** Optional fallback shown in chats without a per-chat entry. */
      default: null,
      /**
       * @type {Array<{id:string,key:string,label:string,type:'color'|'image'|'gradient'|'none',value:string,fit:'cover'|'contain'|'fill'|'tile',position:string,at:number}>}
       * `fit` and `position` tailor how a background image (or gradient) fills
       * the chat pane: cover crops around the anchor, contain shows it whole,
       * fill stretches it, tile repeats it at natural size.
       */
      items: [],
    },

    ui: {
      compactList: false,
      widePanel: false,
      hideReadReceipts: false,
      /** Blur photos/videos in the chat until the message is hovered. */
      blurMedia: false,
      /** Blur the chat list until a row is hovered. */
      blurChatList: false,
      /** Blur the whole app permanently (or via the keyboard shortcut). */
      privacyMode: false,
      /** Blur the whole app only while this browser window is unfocused. */
      autoBlurOnBlur: false,
      /** Hide profile photos in the sidebar and conversation header. */
      hideAvatars: false,
      /** Chat text size in px; 0 keeps WhatsApp's own size. */
      fontSize: 0,
      /** Extra vertical gap between messages in px; 0 keeps WhatsApp's own spacing. */
      messageSpacing: 0,
      /** Maximum bubble width as a percentage; 0 keeps WhatsApp's own width. */
      bubbleWidth: 0,
    },

    /** Keep WhatsApp's "last seen ..." header line visible once it hides it. */
    lastSeen: {
      enabled: true,
    },

    advanced: {
      debug: false,
    },
  };

  /**
   * Merge stored values over defaults. Object keys present in the store but not
   * in the defaults are dropped on purpose: stale config from an older build
   * should not leak into the new one.
   */
  function merge(base, override) {
    if (!override || typeof override !== "object") return clone(base);
    const out = clone(base);
    for (const key of Object.keys(base)) {
      const incoming = override[key];
      if (incoming === undefined) continue;
      const baseValue = base[key];
      if (
        baseValue &&
        typeof baseValue === "object" &&
        !Array.isArray(baseValue) &&
        incoming &&
        typeof incoming === "object" &&
        !Array.isArray(incoming)
      ) {
        out[key] = merge(baseValue, incoming);
      } else {
        out[key] = incoming;
      }
    }
    return out;
  }

  function clone(o) {
    return JSON.parse(JSON.stringify(o));
  }

  function getIn(obj, path) {
    const parts = path.split(".");
    let node = obj;
    for (const p of parts) {
      if (!node || typeof node !== "object") return undefined;
      node = node[p];
    }
    return node;
  }

  function setIn(obj, path, value) {
    const parts = path.split(".");
    let node = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (typeof node[parts[i]] !== "object" || node[parts[i]] === null) {
        node[parts[i]] = {};
      }
      node = node[parts[i]];
    }
    node[parts[parts.length - 1]] = value;
    return obj;
  }

  /* ---- background validation ------------------------------------------------
     Background entries reach both extension pages (as computed styles) and the
     WhatsApp page (as CSS custom properties / a background-image URL). Imported
     backups and existing storage must never be able to smuggle an external
     url(...), image-set(...) or arbitrary data URL into either context, so every
     boundary validates the same values with the helpers below. */

  const BACKGROUND_TYPES = ["color", "image", "gradient", "none"];
  const BACKGROUND_FITS = ["cover", "contain", "fill", "tile"];
  /** CSS background-position anchors the image controls expose. */
  const BACKGROUND_POSITIONS = [
    "center",
    "top",
    "bottom",
    "left",
    "right",
    "top left",
    "top right",
    "bottom left",
    "bottom right",
  ];
  const BG_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
  const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
  const MAX_GRADIENT_LENGTH = 500;
  const MAX_LABEL_LENGTH = 200;
  const MAX_IMAGE_DATA_URL_LENGTH = 4_000_000;
  const DEFAULT_BG_ID = "default";
  const DEFAULT_BG_KEY = "__default__";

  const GRADIENT_FUNCTIONS = new Set([
    "linear-gradient",
    "radial-gradient",
    "conic-gradient",
    "repeating-linear-gradient",
    "repeating-radial-gradient",
    "repeating-conic-gradient",
  ]);
  const GRADIENT_VALUE_FUNCTIONS = new Set([
    "rgb",
    "rgba",
    "hsl",
    "hsla",
    "hwb",
    "lab",
    "lch",
    "oklab",
    "oklch",
    "color",
    "color-mix",
    "calc",
    "min",
    "max",
    "clamp",
  ]);
  const BANNED_GRADIENT_IDENTIFIERS = new Set([
    "url",
    "image-set",
    "cross-fade",
    "element",
    "var",
    "env",
    "attr",
    "expression",
  ]);

  /**
   * Validate a CSS gradient without a browser CSS parser.
   *
   * Accepts one or more comma-separated linear/radial/conic gradients and the
   * colour/math functions needed inside their stops. Rejects quotes, escapes,
   * comments, url(), image-set(), var() and every other function or token that
   * could fetch a resource or expand into arbitrary CSS. Returns the trimmed
   * gradient string, or null when invalid.
   */
  function sanitizeGradient(value) {
    if (typeof value !== "string") return null;
    const src = value.trim();
    if (!src || src.length > MAX_GRADIENT_LENGTH) return null;
    if (/[\u0000-\u001f\u007f\\"'`;{}@!]/.test(src)) return null;
    if (src.includes("/*") || src.includes("*/")) return null;

    const n = src.length;
    let i = 0;

    const skipSpace = () => {
      while (i < n && /\s/.test(src[i])) i++;
    };
    const readIdent = () => {
      const start = i;
      while (i < n && /[A-Za-z-]/.test(src[i])) i++;
      return src.slice(start, i).toLowerCase();
    };

    function parseArguments() {
      let content = false;
      while (i < n) {
        const ch = src[i];
        if (ch === ")") {
          i++;
          return content;
        }
        if (/\s/.test(ch)) {
          i++;
          continue;
        }
        if (/[A-Za-z-]/.test(ch)) {
          const name = readIdent();
          if (!name) return false;
          if (i < n && src[i] === "(") {
            if (!GRADIENT_VALUE_FUNCTIONS.has(name)) return false;
            i++;
            if (!parseArguments()) return false;
            content = true;
            continue;
          }
          if (BANNED_GRADIENT_IDENTIFIERS.has(name)) return false;
          content = true;
          continue;
        }
        if (/[0-9#%.,+\-/]/.test(ch)) {
          content = true;
          i++;
          continue;
        }
        return false;
      }
      return false;
    }

    function parseGradient() {
      const name = readIdent();
      if (!GRADIENT_FUNCTIONS.has(name)) return false;
      if (src[i] !== "(") return false;
      i++;
      return parseArguments();
    }

    skipSpace();
    if (!parseGradient()) return null;
    skipSpace();
    while (i < n && src[i] === ",") {
      i++;
      skipSpace();
      if (!parseGradient()) return null;
      skipSpace();
    }
    return i === n ? src : null;
  }

  /** "#RRGGBB" → lower-case string, or `fallback` (null by default) when invalid. */
  function sanitizeColor(value, fallback) {
    const v = typeof value === "string" ? value.trim() : "";
    if (HEX_COLOR_RE.test(v)) return v.toLowerCase();
    return fallback === undefined ? null : fallback;
  }

  /** The six custom-palette colours, each validated as #RRGGBB with defaults. */
  function sanitizePaletteCustom(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const base = DEFAULTS.dark.custom;
    const out = {};
    for (const key of ["bg", "surface", "text", "accent", "bubbleOut", "bubbleIn"]) {
      out[key] = sanitizeColor(src[key], base[key]) || base[key];
    }
    return out;
  }

  /** Raster data URL only: SVG and remote URLs are deliberately rejected. */
  function sanitizeImageDataUrl(value) {
    if (typeof value !== "string") return null;
    if (value.length > MAX_IMAGE_DATA_URL_LENGTH) return null;
    const m = /^data:image\/(?:jpeg|jpg|png|gif|webp|avif);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(
      value
    );
    if (!m || m[1].length < 4 || m[1].length % 4 !== 0) return null;
    return value;
  }

  /** Clamp the black veil opacity to the range the UI exposes (0..0.8). */
  function clampDim(value, fallback) {
    const def = fallback === undefined ? 0.35 : fallback;
    const n =
      typeof value === "number"
        ? value
        : typeof value === "string" && value.trim() !== ""
          ? Number(value)
          : NaN;
    if (!Number.isFinite(n)) return def;
    return Math.min(0.8, Math.max(0, n));
  }

  /** Clamp an image-effect number to [min, max], falling back when invalid. */
  function clampRange(value, fallback, min, max) {
    const n =
      typeof value === "number"
        ? value
        : typeof value === "string" && value.trim() !== ""
          ? Number(value)
          : NaN;
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  /* ---- media proxy allowlist and size cap -----------------------------------
     Shared by the content-script reader and the background worker so the two
     boundaries can never drift apart. Only WhatsApp's page origin and its media
     CDN over HTTPS are fetchable, and no single response may exceed 32 MB. */

  const MEDIA_SIZE_CAP = 32 * 1024 * 1024;
  const MEDIA_PAGE_HOST = "web.whatsapp.com";
  const MEDIA_CDN_HOST_RE = /(^|\.)whatsapp\.net$/;
  /** Maximum number of base64 characters carried by one runtime message. */
  const MEDIA_CHUNK_CHARS = 512 * 1024;
  /** Maximum base64 length accepted by the extension-origin media store. */
  const MEDIA_STORE_DATA_CAP = 48 * 1024 * 1024;

  function isAllowedMediaHost(hostname) {
    const h = typeof hostname === "string" ? hostname.toLowerCase() : "";
    return h === MEDIA_PAGE_HOST || MEDIA_CDN_HOST_RE.test(h);
  }

  function finiteNumber(value) {
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value === "string" && value.trim() !== "") {
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  function clampInt(value, fallback, min, max) {
    const n = finiteNumber(value);
    const base = finiteNumber(fallback);
    const chosen = n === null ? (base === null ? min : base) : n;
    return Math.min(max, Math.max(min, Math.round(chosen)));
  }

  function boolOr(value, fallback) {
    return typeof value === "boolean" ? value : !!fallback;
  }

  /** Normalise the media-cache limits shared by the popup, worker and content script. */
  function sanitizeMedia(raw, fallback) {
    const base = fallback && typeof fallback === "object" ? fallback : DEFAULTS.media;
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    return {
      maxFiles: clampInt(src.maxFiles, base.maxFiles, 1, 5000),
      maxBytes: clampInt(src.maxBytes, base.maxBytes, 1024 * 1024, 4 * 1024 * 1024 * 1024),
      maxAgeDays: clampInt(src.maxAgeDays, base.maxAgeDays, 0, 3650),
      clearOnStartup: boolOr(src.clearOnStartup, base.clearOnStartup),
    };
  }

  /** Normalise the layout/privacy switches and their numeric controls. */
  function sanitizeUi(raw, fallback) {
    const base = fallback && typeof fallback === "object" ? fallback : DEFAULTS.ui;
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const fontSize = clampInt(src.fontSize, base.fontSize, 0, 22);
    const font = fontSize >= 12 && fontSize <= 22 ? fontSize : 0;
    const spacing = clampInt(src.messageSpacing, base.messageSpacing, 0, 16);
    const width = clampInt(src.bubbleWidth, base.bubbleWidth, 0, 100);
    return {
      compactList: boolOr(src.compactList, base.compactList),
      widePanel: boolOr(src.widePanel, base.widePanel),
      hideReadReceipts: boolOr(src.hideReadReceipts, base.hideReadReceipts),
      blurMedia: boolOr(src.blurMedia, base.blurMedia),
      blurChatList: boolOr(src.blurChatList, base.blurChatList),
      privacyMode: boolOr(src.privacyMode, base.privacyMode),
      autoBlurOnBlur: boolOr(src.autoBlurOnBlur, base.autoBlurOnBlur),
      hideAvatars: boolOr(src.hideAvatars, base.hideAvatars),
      fontSize: font,
      messageSpacing: spacing,
      bubbleWidth: width >= 45 && width <= 100 ? width : 0,
    };
  }

  function sanitizeBackgroundItem(item) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const key = typeof item.key === "string" ? item.key.trim() : "";
    const type = typeof item.type === "string" ? item.type : "";
    if (!BG_ID_RE.test(id) || !key || key.length > 300 || !BACKGROUND_TYPES.includes(type)) {
      return null;
    }

    let value = "";
    if (type === "color" || type === "none") {
      value = sanitizeColor(item.value) || "";
      if (!value) return null;
    } else if (type === "gradient") {
      value = sanitizeGradient(item.value) || "";
      if (!value) return null;
    }

    const rawLabel = typeof item.label === "string" ? item.label.trim() : "";
    const label = (rawLabel || key).slice(0, MAX_LABEL_LENGTH);
    const at = Number(item.at);
    return {
      id,
      key,
      label,
      type,
      value,
      fit: BACKGROUND_FITS.includes(item.fit) ? item.fit : "cover",
      position: BACKGROUND_POSITIONS.includes(item.position) ? item.position : "center",
      /* Image-only effects; defaults are the identity (no visible change). */
      blur: Math.round(clampRange(item.blur, 0, 0, 20) * 2) / 2,
      brightness: Math.round(clampRange(item.brightness, 1, 0.5, 1.5) * 100) / 100,
      contrast: Math.round(clampRange(item.contrast, 1, 0.5, 1.5) * 100) / 100,
      saturate: Math.round(clampRange(item.saturate, 1, 0, 2) * 100) / 100,
      grayscale: Math.round(clampRange(item.grayscale, 0, 0, 1) * 100) / 100,
      sharpen: Math.round(clampRange(item.sharpen, 0, 0, 1) * 100) / 100,
      at: Number.isFinite(at) && at >= 0 ? at : 0,
    };
  }

  /** The optional global fallback background; it always uses the fixed id/key. */
  function sanitizeDefaultBackground(item) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    return sanitizeBackgroundItem(
      Object.assign({}, item, {
        id: DEFAULT_BG_ID,
        key: DEFAULT_BG_KEY,
        label: item.label || "Default",
      })
    );
  }

  function sanitizeBackgrounds(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const seen = new Set();
    const items = [];
    for (const candidate of Array.isArray(src.items) ? src.items : []) {
      const clean = sanitizeBackgroundItem(candidate);
      if (!clean || seen.has(clean.id)) continue;
      if (clean.key === DEFAULT_BG_KEY || clean.id === DEFAULT_BG_ID) continue;
      seen.add(clean.id);
      items.push(clean);
    }
    return {
      enabled: typeof src.enabled === "boolean" ? src.enabled : DEFAULTS.backgrounds.enabled,
      dim: clampDim(src.dim, DEFAULTS.backgrounds.dim),
      default: sanitizeDefaultBackground(src.default),
      items,
    };
  }

  root.WAT_SHARED = {
    STORAGE_KEY,
    DEFAULTS,
    MEDIA_SIZE_CAP,
    MEDIA_PAGE_HOST,
    MEDIA_CHUNK_CHARS,
    MEDIA_STORE_DATA_CAP,
    DEFAULT_BG_ID,
    DEFAULT_BG_KEY,
    BACKGROUND_FITS,
    BACKGROUND_POSITIONS,
    sanitizePaletteCustom,
    merge,
    clone,
    getIn,
    setIn,
    isAllowedMediaHost,
    sanitizeGradient,
    sanitizeColor,
    sanitizeImageDataUrl,
    clampDim,
    sanitizeMedia,
    sanitizeUi,
    sanitizeBackgroundItem,
    sanitizeDefaultBackground,
    sanitizeBackgrounds,
  };
})(typeof window !== "undefined" ? window : self);