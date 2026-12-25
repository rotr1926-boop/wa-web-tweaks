/**
 * Media bytes for deleted-message recovery.
 *
 * WHY A SEPARATE STORE
 * The text cache lives in `chrome.storage.session`, which caps out at 10 MB. That
 * is fine for text and useless for photos, so media goes to IndexedDB instead.
 *
 * WHY CAPTURE IS EAGER
 * WhatsApp Web renders photos, audio and video as `blob:` URLs that it revokes the
 * moment the message leaves the DOM — which is exactly what happens when a message
 * is deleted. There is no URL left to fetch afterwards, so the bytes have to be read
 * while the media is still on screen. Anything that was never seen cannot be
 * recovered; that is a limit of the platform, not of this cache.
 *
 * WHERE THE BYTES LIVE
 * IndexedDB on the *extension* origin, owned by the service worker. Content
 * scripts run in the page's origin, so storing the database there would let
 * WhatsApp's own scripts read it; every write and read is proxied through the
 * worker instead, with bytes carried as base64 over extension messaging. The
 * page's scripts cannot reach extension-origin storage. Everything is still
 * local disk and never leaves the machine.
 *
 * BUDGET
 * Oldest-first eviction once either limit is hit (see `settings.media`). Defaults
 * are 100 files / 100 MB so a long browsing session cannot fill the disk.
 */
(function (NS) {
  "use strict";

  const SHARED = window.WAT_SHARED || null;
  const DEFAULTS =
    (SHARED && SHARED.DEFAULTS && SHARED.DEFAULTS.media) || {
      maxFiles: 100,
      maxBytes: 100 * 1024 * 1024,
      maxAgeDays: 30,
      clearOnStartup: false,
    };
  const MEDIA_SIZE_CAP = (SHARED && SHARED.MEDIA_SIZE_CAP) || 32 * 1024 * 1024;
  const MEDIA_CHUNK_CHARS = (SHARED && SHARED.MEDIA_CHUNK_CHARS) || 512 * 1024;
  const MEDIA_STORE_DATA_CAP = (SHARED && SHARED.MEDIA_STORE_DATA_CAP) || 48 * 1024 * 1024;
  const MEDIA_PAGE_HOST = (SHARED && SHARED.MEDIA_PAGE_HOST) || "web.whatsapp.com";
  const PAGE_ORIGIN = "https://" + MEDIA_PAGE_HOST;
  const isAllowedMediaHost =
    SHARED && typeof SHARED.isAllowedMediaHost === "function"
      ? SHARED.isAllowedMediaHost
      : (hostname) =>
          hostname === MEDIA_PAGE_HOST || /(^|\.)whatsapp\.net$/.test(hostname);

  let broken = false;

  /** key -> object URL handed to an <img>/<video>/<audio> element. */
  const urls = new Map();

  /** Send one message to the service worker; resolves null when it is absent. */
  async function sendToWorker(message) {
    try {
      const mr = typeof chrome !== "undefined" && chrome.runtime;
      if (!mr || typeof mr.sendMessage !== "function") return null;
      const res = await mr.sendMessage(message);
      return res || null;
    } catch (_) {
      return null;
    }
  }

  function bytesToBase64(bytes) {
    let bin = "";
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(bin);
  }

  function base64ToBlob(data, mime) {
    let bin;
    try {
      bin = atob(data);
    } catch (_) {
      return null;
    }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime || "" });
  }

  async function blobToBase64(blob) {
    if (!blob || typeof blob.arrayBuffer !== "function") return null;
    const buf = await blob.arrayBuffer();
    return bytesToBase64(new Uint8Array(buf));
  }

  /** Classify a mime type into something we know how to render. */
  function kindOf(mime, url) {
    const t = String(mime || "").toLowerCase();
    const u = String(url || "").toLowerCase();
    if (t.startsWith("image/") || /\.(jpe?g|png|gif|webp|avif)(\?|$)/.test(u)) return "image";
    if (t.startsWith("video/") || /\.(mp4|3gp|webm|mov)(\?|$)/.test(u)) return "video";
    if (t.startsWith("audio/") || /\.(m4a|mp3|ogg|opus|aac|wav)(\?|$)/.test(u)) return "audio";
    return "file";
  }

  const EXT = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/avif": "avif",
    "image/svg+xml": "svg",
    "application/pdf": "pdf",
    "video/mp4": "mp4",
    "video/3gpp": "3gp",
    "video/webm": "webm",
    "audio/mp4": "m4a",
    "audio/mpeg": "mp3",
    "audio/ogg": "ogg",
    "audio/aac": "aac",
  };

  function extFor(mime) {
    /* A data: URL can carry parameters ("image/svg+xml;charset=utf-8"); strip
       them before deriving an extension, or the fallback produces "svgxml". */
    const t = String(mime || "").toLowerCase().split(";")[0].trim();
    if (EXT[t]) return EXT[t];
    const base = t.split("/")[1] || "bin";
    const clean = base.replace(/\+xml$/, "").replace(/[^a-z0-9]/g, "");
    return clean.slice(0, 5) || "bin";
  }

  /* ---- reading bytes off the page ---------------------------------------- */

  /* Why media fails to read, counted. A user's `media ok 0` cannot be debugged
     from the outside: "no source on the row yet", "the CDN refused the CORS
     request", "IndexedDB never opened" and "the blob write failed" are four
     different problems and the diagnostics have to show which one happened. */
  const diag = {
    /* Rows `present()` said were media, and how often capture() was actually
       reached. `media ok 0` alone does not say whether no row looked like an
       attachment (WhatsApp changed its markup) or everything was already in the
       cache — the two fixes have nothing in common. */
    present: 0,
    presentTrue: 0, /* of those, how many actually looked like media */
    calls: 0, /* times capture() actually ran past its guards */
    mediaOff: 0, /* capture() skipped because cacheMedia was switched off */
    sources: 0, /* rows that had at least one readable source */
    noSource: 0, /* media-looking row with no usable source yet */
    dataOk: 0,
    dataFail: 0,
    proxyOk: 0,
    proxyFail: 0,
    fetchFail: 0,
    blocked: 0,
    cors: 0,
    idbBroken: 0,
    putFail: 0,
    already: 0,
  };

  /** Decode a `data:` URL into a Blob. Contrary to the CDN, this always works. */
  function dataUrlBlob(url) {
    /* MIME parameters are legal: `data:image/svg+xml;charset=utf-8,...` and
       `data:image/png;base64,...` both have to decode. The old `[^,;]*` stopped
       at the first semicolon and rejected every URL with a charset. */
    const m = /^data:([^,]*?)(;base64)?,(.*)$/is.exec(url);
    if (!m) return null;
    const mime = m[1] || "application/octet-stream";
    const payload = m[3] || "";
    if (m[2]) {
      let bin;
      try {
        bin = atob(payload);
      } catch (_) {
        try {
          bin = atob(decodeURIComponent(payload));
        } catch (_) {
          return null;
        }
      }
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    /* Rare non-base64 data URLs; keep them as raw text. */
    return new Blob([payload], { type: mime });
  }

  /**
   * Ask the service worker to fetch a remote URL on the extension's behalf.
   *
   * The CDN serves media to the page without CORS headers, so a content-script
   * `fetch` is rejected by the browser even though the bytes are fine — the
   * extension, with `host_permissions` for the CDN, has no same-origin policy
   * problem at all. The bytes come back base64 over one message; small enough
   * for the images and clips WhatsApp actually shows in a chat.
   */
  function cancelBody(res) {
    try {
      if (res && res.body && typeof res.body.cancel === "function") {
        const pending = res.body.cancel();
        if (pending && typeof pending.catch === "function") pending.catch(() => {});
      }
    } catch (_) {
      /* already closed or locked */
    }
  }

  function parseUrl(src) {
    try {
      const base =
        typeof location !== "undefined" && location && location.href
          ? location.href
          : undefined;
      return base ? new URL(src, base) : new URL(src);
    } catch (_) {
      return null;
    }
  }

  function isPageOriginUrl(url) {
    return (
      !!url &&
      url.protocol === "https:" &&
      url.hostname === MEDIA_PAGE_HOST &&
      url.origin === PAGE_ORIGIN
    );
  }

  function isPageBlobUrl(url) {
    if (!url || url.protocol !== "blob:") return false;
    return (
      url.origin === PAGE_ORIGIN ||
      String(url.href || "").startsWith("blob:" + PAGE_ORIGIN + "/")
    );
  }

  function responseUrlAllowed(res, fallbackUrl) {
    const raw = res && typeof res.url === "string" && res.url ? res.url : fallbackUrl;
    const parsed = parseUrl(raw);
    if (!parsed) return false;
    if (parsed.protocol === "blob:") return isPageBlobUrl(parsed);
    return (
      parsed.protocol === "https:" && isAllowedMediaHost(parsed.hostname)
    );
  }

  async function readViaBackground(url) {
    try {
      const mr = chrome && chrome.runtime;
      if (!mr || typeof mr.sendMessage !== "function") return { err: "no-proxy" };
      let res;
      try {
        res = await mr.sendMessage({ type: "wat-fetch-media", url });
      } catch (_) {
        res = null;
      }
      if (!res || !res.ok || !res.data) return { err: (res && res.error) || "proxy-fail" };
      if (
        res.data.length >
        Math.ceil(MEDIA_SIZE_CAP / 3) * 4
      ) {
        return { err: "too-large" };
      }
      let bin;
      try {
        bin = atob(res.data);
      } catch (_) {
        return { err: "proxy-decode" };
      }
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      if (bytes.length > MEDIA_SIZE_CAP) return { err: "too-large" };
      return { blob: new Blob([bytes], { type: res.mime || "" }) };
    } catch (_) {
      return { err: "proxy-throw" };
    }
  }

  async function fetchBlob(url) {
    try {
      const res = await fetch(url, { credentials: "include", cache: "force-cache" });
      if (!res.ok) {
        cancelBody(res);
        return { err: "http-" + res.status };
      }
      if (!responseUrlAllowed(res, url)) {
        cancelBody(res);
        return { err: "denied" };
      }
      const headers = res.headers;
      const declared =
        headers && typeof headers.get === "function"
          ? Number(headers.get("content-length") || 0)
          : 0;
      if (Number.isFinite(declared) && declared > MEDIA_SIZE_CAP) {
        cancelBody(res);
        return { err: "too-large" };
      }
      const type =
        (headers && typeof headers.get === "function" && headers.get("content-type")) || "";
      const reader =
        res.body && typeof res.body.getReader === "function" ? res.body.getReader() : null;
      let blob;
      if (reader) {
        const chunks = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MEDIA_SIZE_CAP) {
            try {
              await reader.cancel();
            } catch (_) {
              /* ignore */
            }
            return { err: "too-large" };
          }
          chunks.push(value);
        }
        blob = new Blob(chunks, { type });
      } else {
        const buf = await res.arrayBuffer();
        if (buf.byteLength > MEDIA_SIZE_CAP) return { err: "too-large" };
        blob = new Blob([buf], { type });
      }
      if (!blob || !blob.size) return { err: "empty" };
      return { blob };
    } catch (err) {
      return { err: "cors" };
    }
  }

  /**
   * Turn a media element's current source into a Blob.
   *
   * `blob:` URLs are same-origin and always readable. `data:` URLs decode
   * locally. Absolute https URLs point at WhatsApp's CDN, which does not send
   * CORS headers for the page origin, so they are fetched through the service
   * worker instead of directly. Only HTTPS URLs on `web.whatsapp.com` and
   * `*.whatsapp.net` are accepted; the direct-fetch fallback is restricted to
   * `https://web.whatsapp.com/...` and every path obeys the same 32 MB cap.
   *
   * Returns `{blob}` on success or `{err}` on failure — never throws, because a
   * media read must not take the text cache down with it.
   */
  async function readBlob(url) {
    const src = String(url || "");
    if (!src) return { err: "no-url" };
    if (/^data:/i.test(src)) {
      /* Reject an oversized data URL before decoding or base64-allocation can
         spend memory on a payload the store would refuse anyway. */
      if (src.length > Math.ceil((MEDIA_SIZE_CAP * 4) / 3) + 1024) {
        return { err: "too-large" };
      }
      const blob = dataUrlBlob(src);
      if (!blob) return { err: "data-decode" };
      if (blob.size > MEDIA_SIZE_CAP) return { err: "too-large" };
      return { blob };
    }
    const parsed = parseUrl(src);
    if (!parsed) return { err: "bad-url" };
    if (parsed.protocol === "blob:") {
      if (!isPageBlobUrl(parsed)) return { err: "denied" };
      return fetchBlob(parsed.href);
    }
    if (parsed.protocol !== "https:" || !isAllowedMediaHost(parsed.hostname)) {
      return { err: "denied" };
    }
    const proxied = await readViaBackground(parsed.href);
    if (proxied && proxied.blob) return proxied;
    const proxyDenied =
      proxied &&
      (proxied.err === "denied" ||
        proxied.err === "too-large" ||
        proxied.err === "bad-url");
    let direct = null;
    if (!proxyDenied && isPageOriginUrl(parsed)) {
      direct = await fetchBlob(parsed.href);
      if (direct && direct.blob) return direct;
    }
    const directErr = direct && direct.err;
    /* A direct fallback rejected by the URL allowlist is a block, not a generic
       proxy failure, even when the worker was unreachable. */
    if (directErr === "denied" || directErr === "bad-url") return { err: directErr };
    /* Prefer the proxy's verdict: "no-proxy" means the SW never even tried,
       which is a different problem from the CDN refusing CORS. */
    return {
      err: (proxied && proxied.err) || directErr || "proxy-fail",
    };
  }

  /** Anything that looks like an attachment, whether or not it has bytes yet. */
  function looksLikeMedia(row) {
    if (!row || !row.querySelector) return false;
    /* Deliberately wider than sourcesIn(). A document, a sticker or a poll has no
       fetchable URL until it is opened — WhatsApp only mints one on click — so
       asking "is there a source?" would classify those messages as having nothing
       to keep, and the whole row would be dropped from the cache before anyone
       ever looked. This decides whether the row is worth an entry at all. */
    return !!row.querySelector(
      [
        /* Emoji are <img> too, and a text message full of them is not an
           attachment — otherwise an emoji row would sit in the retry loop for a
           source that never exists and would show up as a bogus media failure. */
        "img:not(.emoji):not([data-plain-text])",
        "video",
        "audio",
        "source",
        "picture",
        "canvas",
        /* Documents, spreadsheets, archives: the download row WhatsApp draws. */
        '[data-icon^="document-"]',
        '[data-icon="attach-file"]',
        '[data-icon="download"]',
        "a[download]",
        /* Voice notes draw a play button; the audio element appears on play. */
        '[data-icon="play"]',
        '[data-icon="mic"]',
        '[data-icon="graphic-eq"]',
        /* Polls, contact cards, shared locations. */
        '[data-icon="poll"]',
        '[data-icon="ads-message"]',
        '[data-icon="location"]',
        '[data-icon="vcard"]',
        /* Whatever the row already tagged as carrying an asset. */
        "[data-asset-path]",
        '[style*="background-image"]',
      ].join(",")
    );
  }

  /** Media sources currently present in a message row. */
  function sourcesIn(row) {
    const out = [];
    const seen = new Set();

    const push = (el, url) => {
      if (!url || seen.has(url)) return;
      seen.add(url);
      out.push(url);
    };

    /* Reads like an avatar, a reaction emoji or a quote-header thumbnail.
       Unconditional, not just inside `[data-icon]`: those wrappers move between
       builds, and storing a 40px contact avatar as "the media of this message"
       is worse than storing nothing, because the recovered block then shows
       somebody's face as the content of the message. */
    const tooSmall = (el) => {
      const attrW = Number(el.getAttribute("width") || 0);
      const attrH = Number(el.getAttribute("height") || 0);
      const natW = Number(el.naturalWidth || 0);
      const natH = Number(el.naturalHeight || 0);
      /* Only a pair we actually know can rule the image out; a lazy thumbnail with
         no dimensions yet is kept, because it is usually the real attachment. */
      if (attrW && attrH) return attrW <= 64 && attrH <= 64;
      if (natW && natH) return natW <= 64 && natH <= 64;
      return false;
    };

    const isEmoji = (el) =>
      (el.classList && el.classList.contains("emoji")) ||
      el.hasAttribute("data-plain-text");

    for (const img of Array.from(row.querySelectorAll("img, picture source"))) {
      if (isEmoji(img) || tooSmall(img)) continue;
      push(img, img.currentSrc || img.src);
    }
    for (const v of Array.from(row.querySelectorAll("video, video source, audio, audio source"))) {
      push(v, v.currentSrc || v.src);
    }

    /* Thumbnails WhatsApp paints as a background image instead of an <img>. A
       deleted photo often survives only here, so skipping it loses exactly the
       bytes the feature exists to keep. */
    for (const el of Array.from(row.querySelectorAll('[style*="background-image"]'))) {
      const style = el.getAttribute("style") || "";
      const m = /url\((['"]?)(.*?)\1\)/.exec(style);
      if (m && m[2]) push(el, m[2]);
    }

    for (const link of Array.from(row.querySelectorAll("a[href], a[download]"))) {
      const href = link.getAttribute("href") || "";
      if (href.startsWith("blob:") || /\.(jpe?g|png|gif|webp|avif|mp4|3gp|m4a|mp3|pdf|webm|ogg|opus)(\?|$)/i.test(href)) {
        push(link, href);
      }
    }

    return out;
  }

  /* ---- public API --------------------------------------------------------- */

  NS.media = {
    /**
     * Does this row carry an attachment at all?
     *
     * Wider than "has a source right now": documents, stickers and voice notes
     * only get a URL once WhatsApp is asked for one, so a source-based test would
     * report them as empty and the caller would drop the message entirely.
     */
    present(row) {
      diag.present += 1;
      const yes = looksLikeMedia(row);
      if (yes) diag.presentTrue += 1;
      return yes;
    },

    /**
     * Cache the media belonging to a message, if it is not cached already.
     * Fire-and-forget: the text cache must not wait on bytes.
     *
     * Returns null when there was nothing readable *yet*, which is not the same as
     * "nothing here": WhatsApp loads thumbnails lazily and mints document URLs on
     * open, so the caller is expected to try again on a later pass rather than
     * give up on the first miss.
     */
    async capture(key, row, settings) {
      if (broken) {
        diag.idbBroken += 1;
        return null;
      }
      diag.calls += 1;
      if (!settings || settings.deleted.cacheMedia === false) {
        diag.mediaOff += 1;
        return null;
      }
      const limits = Object.assign({}, DEFAULTS, settings && settings.media);

      if (await this.has(key)) {
        diag.already += 1;
        return { already: true };
      }

      const sources = sourcesIn(row);
      if (!sources.length) {
        diag.noSource += 1;
        return null;
      }
      diag.sources += 1;

      for (const url of sources) {
        const read = await readBlob(url);
        if (!read || !read.blob) {
          const why = (read && read.err) || "unknown";
          if (why === "cors") diag.cors += 1;
          else if (why === "denied" || why === "bad-url") diag.blocked += 1;
          else if (why === "no-proxy" || why === "proxy-fail" || why === "proxy-decode" || why === "proxy-throw") diag.proxyFail += 1;
          else if (why === "data-decode") diag.dataFail += 1;
          else diag.fetchFail += 1;
          continue;
        }
        if (url.startsWith("data:")) diag.dataOk += 1;
        else if (/^https?:/i.test(url)) diag.proxyOk += 1;

        const rec = {
          key,
          blob: read.blob,
          mime: read.blob.type || "",
          kind: kindOf(read.blob.type, url),
          ext: extFor(read.blob.type),
          size: read.blob.size,
          at: Date.now(),
        };
        const stored = await this.put(rec, limits);
        if (!stored) {
          diag.putFail += 1;
          continue;
        }
        NS.log("cached media for", key, rec.kind, rec.size);
        return { ok: true, rec };
      }
      return null;
    },

    async put(rec, limits) {
      if (!rec || !rec.blob) return null;
      try {
        const data = await blobToBase64(rec.blob);
        if (!data || data.length > MEDIA_STORE_DATA_CAP) return null;
        const meta = {
          key: rec.key,
          mime: rec.mime || "",
          kind: rec.kind || "file",
          ext: rec.ext || "bin",
          size: rec.size || rec.blob.size || 0,
          at: rec.at || Date.now(),
        };
        const safeLimits = limits || DEFAULTS;
        let res;
        if (data.length <= MEDIA_CHUNK_CHARS) {
          res = await sendToWorker({
            type: "wat-media-put",
            rec: Object.assign({}, meta, { data }),
            limits: safeLimits,
          });
        } else {
          res = await this.putChunked(meta, data, safeLimits);
        }
        if (!res || !res.ok) {
          if (res && res.error === "unavailable") broken = true;
          return null;
        }
        return rec;
      } catch (_) {
        return null;
      }
    },

    async putChunked(meta, data, limits) {
      const uploadId =
        "u-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
      const totalChars = data.length;
      const totalChunks = Math.ceil(totalChars / MEDIA_CHUNK_CHARS);
      const begin = await sendToWorker({
        type: "wat-media-put-begin",
        uploadId,
        rec: meta,
        totalChars,
        totalChunks,
        limits,
      });
      if (!begin || !begin.ok) return begin || { ok: false, error: "put-failed" };
      for (let index = 0; index < totalChunks; index++) {
        const chunk = data.slice(index * MEDIA_CHUNK_CHARS, (index + 1) * MEDIA_CHUNK_CHARS);
        const res = await sendToWorker({
          type: "wat-media-put-chunk",
          uploadId,
          index,
          last: index === totalChunks - 1,
          data: chunk,
          limits,
        });
        if (!res || !res.ok) {
          await sendToWorker({ type: "wat-media-put-abort", uploadId });
          return res || { ok: false, error: "put-failed" };
        }
      }
      return { ok: true };
    },

    async has(key) {
      const res = await sendToWorker({ type: "wat-media-has", key });
      return !!(res && res.ok && res.found);
    },

    async get(key) {
      const res = await sendToWorker({ type: "wat-media-get", key });
      if (!res || !res.ok || !res.rec) return null;
      let data;
      if (typeof res.rec.data === "string") {
        data = res.rec.data;
      } else if (res.chunked) {
        const chunkCount = Number(res.chunkCount || res.rec.chunkCount);
        if (!Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > 4096) return null;
        const parts = [];
        let total = 0;
        for (let index = 0; index < chunkCount; index++) {
          const chunkRes = await sendToWorker({ type: "wat-media-get-chunk", key, index });
          if (!chunkRes || !chunkRes.ok || typeof chunkRes.data !== "string") return null;
          total += chunkRes.data.length;
          if (total > MEDIA_STORE_DATA_CAP) return null;
          parts.push(chunkRes.data);
        }
        data = parts.join("");
      } else {
        return null;
      }
      const blob = base64ToBlob(data, res.rec.mime);
      if (!blob) return null;
      return {
        key: res.rec.key,
        blob,
        mime: res.rec.mime || "",
        kind: res.rec.kind || "file",
        ext: res.rec.ext || "bin",
        size: res.rec.size || blob.size,
        at: res.rec.at || 0,
      };
    },

    /**
     * A stable object URL for a key, reused across re-renders.
     * Revoking on every render would break images already in the DOM.
     */
    urlFor(key) {
      const cached = urls.get(key);
      if (cached) return Promise.resolve(cached);
      return this.get(key).then((rec) => {
        if (!rec || !rec.blob) return null;
        const existing = urls.get(key);
        if (existing) return existing;
        const url = URL.createObjectURL(rec.blob);
        urls.set(key, url);
        return url;
      }).catch(() => null);
    },

    /** Oldest-first eviction down to the configured limits (worker-side). */
    prune(limits) {
      return sendToWorker({ type: "wat-media-prune", limits: Object.assign({}, DEFAULTS, limits) })
        .then(() => {})
        .catch(() => {});
    },

    async stats() {
      const res = await sendToWorker({ type: "wat-media-stats" });
      if (res && res.ok) {
        const out = { count: res.count || 0, bytes: res.bytes || 0 };
        if (res.oldestAt) out.oldestAt = res.oldestAt;
        if (res.newestAt) out.newestAt = res.newestAt;
        return out;
      }
      return { count: 0, bytes: 0 };
    },

    async clear() {
      for (const u of urls.values()) URL.revokeObjectURL(u);
      urls.clear();
      await sendToWorker({ type: "wat-media-clear" });
    },

    kindOf,
    extFor,

    /** Cumulative reasons media reads failed, for the diagnostics report. */
    diag() {
      return Object.assign({}, diag);
    },
  };
})(window.WAT);
