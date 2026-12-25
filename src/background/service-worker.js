/**
 * Background service worker.
 *
 * There is almost nothing to do here on purpose. The extension needs no alarms,
 * no tab monitoring and no long-lived background state, so the worker stays
 * cheap and the permissions stay minimal. Its jobs are first-run onboarding,
 * extension updates, keyboard shortcuts, the media fetch proxy and the
 * extension-origin media store.
 */
const WELCOME_URL = chrome.runtime.getURL("src/welcome/index.html");

/* Shared schema for the keyboard-shortcut toggles. Chrome runs this as a
   service worker (importScripts), while Firefox runs it as an event page whose
   manifest lists defaults.js before this file. */
let SHARED = self.WAT_SHARED || null;
if (!SHARED) {
  try {
    importScripts("../shared/defaults.js");
    SHARED = self.WAT_SHARED;
  } catch (err) {
    console.warn("[WA Web Tweaks] settings schema unavailable in worker", err);
  }
}

const COMMAND_PATHS = {
  "toggle-deleted-recovery": "deleted.enabled",
  "toggle-oled-dark": "dark.enabled",
  "toggle-blur-media": "ui.blurMedia",
  "toggle-privacy-mode": "ui.privacyMode",
};

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener(async (command) => {
    const path = COMMAND_PATHS[command];
    if (!path || !SHARED) return;
    try {
      const got = await chrome.storage.sync.get(SHARED.STORAGE_KEY);
      const settings = SHARED.merge(SHARED.DEFAULTS, got[SHARED.STORAGE_KEY]);
      SHARED.setIn(settings, path, !SHARED.getIn(settings, path));
      await chrome.storage.sync.set({ [SHARED.STORAGE_KEY]: settings });
    } catch (err) {
      console.warn("[WA Web Tweaks] shortcut toggle failed", err);
    }
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    // Mark the welcome page so a reload of the tab shows the right version.
    chrome.tabs.create({ url: `${WELCOME_URL}?v=${chrome.runtime.getManifest().version}` });
  }

  if (details.reason === "update") {
    console.info(`[WA Web Tweaks] updated to ${chrome.runtime.getManifest().version}`);
  }
});

/* Media proxy --------------------------------------------------------------
   WhatsApp serves media from its CDN without CORS headers, so a content script
   on web.whatsapp.com cannot read the bytes it needs before a deleted message
   is removed from the DOM. The service worker has `host_permissions` for the
   CDN and reads the same URL on the page's behalf; the bytes come back as
   base64 over the one message that asked for them.

   Only the WhatsApp CDN (*.whatsapp.net) and the page origin itself are
   accepted, matching the manifest's scoped host permissions. Other
   whatsapp.com subdomains are not requested and therefore not fetched. */
const CDN_HOST_RE = /(^|\.)whatsapp\.net$/;
const MEDIA_PAGE_HOST = (SHARED && SHARED.MEDIA_PAGE_HOST) || "web.whatsapp.com";
/* A single message can carry ~64 MB before Chrome refuses it, and a chat image
   is a few hundred KB. 32 MB covers the largest clip WhatsApp shows inline
   while staying comfortably inside the messaging budget (43 MB of base64). */
const MEDIA_SIZE_CAP = (SHARED && SHARED.MEDIA_SIZE_CAP) || 32 * 1024 * 1024;
/** Maximum base64 characters carried by one runtime message. */
const MEDIA_CHUNK_CHARS = (SHARED && SHARED.MEDIA_CHUNK_CHARS) || 512 * 1024;

function isAllowedMediaHost(hostname) {
  if (SHARED && typeof SHARED.isAllowedMediaHost === "function") {
    return SHARED.isAllowedMediaHost(hostname);
  }
  const h = typeof hostname === "string" ? hostname.toLowerCase() : "";
  return h === MEDIA_PAGE_HOST || CDN_HOST_RE.test(h);
}

function cancelResponseBody(res) {
  try {
    if (res && res.body && typeof res.body.cancel === "function") {
      const pending = res.body.cancel();
      if (pending && typeof pending.catch === "function") pending.catch(() => {});
    }
  } catch (_) {
    /* already closed or locked */
  }
}

function toBase64(bytes) {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

async function handleFetchMedia(message, sendResponse) {
  const url = String(message.url || "");
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_) {
    sendResponse({ ok: false, error: "bad-url" });
    return;
  }

  if (parsed.protocol !== "https:" || !isAllowedMediaHost(parsed.hostname)) {
    sendResponse({ ok: false, error: "denied" });
    return;
  }

  try {
    const res = await fetch(parsed.href, { credentials: "include", redirect: "follow" });
    /* Keep the redirect target honest: only HTTPS on the page and WhatsApp CDN
       are acceptable. Chromium service-worker fetch with redirect:"manual"
       returns an opaque redirect (status 0, no Location), so redirects are
       followed and the final response is validated before any body is read. */
    let finalUrl;
    try {
      finalUrl = new URL(res.url || parsed.href);
    } catch (_) {
      finalUrl = null;
    }
    if (
      res.type === "opaque" ||
      res.type === "opaqueredirect" ||
      !finalUrl ||
      finalUrl.protocol !== "https:" ||
      !isAllowedMediaHost(finalUrl.hostname)
    ) {
      cancelResponseBody(res);
      sendResponse({ ok: false, error: "denied" });
      return;
    }
    if (!res.ok) {
      cancelResponseBody(res);
      sendResponse({ ok: false, error: "http-" + res.status });
      return;
    }
    const length = Number(res.headers.get("content-length") || 0);
    if (Number.isFinite(length) && length > MEDIA_SIZE_CAP) {
      cancelResponseBody(res);
      sendResponse({ ok: false, error: "too-large" });
      return;
    }
    const bufReader = res.body && res.body.getReader ? res.body.getReader() : null;
    const chunks = [];
    let size = 0;
    if (bufReader) {
      for (;;) {
        let step;
        try {
          step = await bufReader.read();
        } catch (err) {
          try {
            await bufReader.cancel();
          } catch (_) {
            /* ignore */
          }
          throw err;
        }
        const { done, value } = step;
        if (done) break;
        size += value.byteLength;
        if (size > MEDIA_SIZE_CAP) {
          try {
            await bufReader.cancel();
          } catch (_) {
            /* ignore */
          }
          sendResponse({ ok: false, error: "too-large" });
          return;
        }
        chunks.push(value);
      }
    } else {
      const buf = await res.arrayBuffer();
      if (buf.byteLength > MEDIA_SIZE_CAP) {
        sendResponse({ ok: false, error: "too-large" });
        return;
      }
      size = buf.byteLength;
      chunks.push(new Uint8Array(buf));
    }

    const out = new Uint8Array(size);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.byteLength;
    }
    sendResponse({
      ok: true,
      data: toBase64(out),
      mime: (res.headers.get("content-type") || "").split(";")[0],
    });
  } catch (err) {
    sendResponse({ ok: false, error: String((err && err.message) || err).slice(0, 60) });
  }
}

/* Extension-origin media store ---------------------------------------------
   Content scripts run in web.whatsapp.com's origin, so IndexedDB there is
   readable by the page's own scripts. The store lives in the worker's
   chrome-extension:// origin instead; content scripts send one message per
   operation and the bytes travel as base64. Metadata is kept in its own object
   store so pruning and stats never pull the bulk bytes into memory.
   The page's scripts cannot reach either store. */
const MEDIA_DB_NAME = "wat-media";
const MEDIA_DB_VERSION = 2;
const MEDIA_DEFAULT_LIMITS =
  (SHARED && SHARED.DEFAULTS && SHARED.DEFAULTS.media) || {
    maxFiles: 100,
    maxBytes: 100 * 1024 * 1024,
    maxAgeDays: 30,
    clearOnStartup: false,
  };
/** Base64 cap: 36 MB of bytes leaves headroom above the 32 MB fetch cap. */
const MEDIA_STORE_DATA_CAP = (SHARED && SHARED.MEDIA_STORE_DATA_CAP) || 48 * 1024 * 1024;
const MEDIA_STORE_NAME = "meta";
const MEDIA_UPLOAD_TTL_MS = 60000;
const MEDIA_UPLOAD_MAX = 4;
const MEDIA_UPLOAD_ID_RE = /^[A-Za-z0-9_-]{6,80}$/;

let mediaDbPromise = null;
/** In-flight chunked uploads, keyed by uploadId. */
const mediaUploads = new Map();

function openMediaDb() {
  if (mediaDbPromise) return mediaDbPromise;
  mediaDbPromise = new Promise((resolve) => {
    let req;
    try {
      req = indexedDB.open(MEDIA_DB_NAME, MEDIA_DB_VERSION);
    } catch (_) {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("blobs")) {
        db.createObjectStore("blobs", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("chunks")) {
        db.createObjectStore("chunks", { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return mediaDbPromise;
}

function requestValue(request) {
  return new Promise((resolve) => {
    request.onsuccess = () => {
      const value = request.result;
      resolve(value === undefined ? null : value);
    };
    request.onerror = () => resolve(null);
  });
}

function mediaTransaction(db, mode, fn) {
  return new Promise((resolve) => {
    let tx;
    try {
      tx = db.transaction(["meta", "blobs", "chunks"], mode);
    } catch (_) {
      resolve(false);
      return;
    }
    try {
      fn(tx.objectStore("meta"), tx.objectStore("blobs"), tx.objectStore("chunks"));
    } catch (_) {
      resolve(false);
      return;
    }
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });
}

function chunkId(key, index) {
  return key + "\u0000" + index;
}

function sanitizeMediaLimits(raw) {
  if (SHARED && typeof SHARED.sanitizeMedia === "function") {
    return SHARED.sanitizeMedia(raw && typeof raw === "object" ? raw : {}, MEDIA_DEFAULT_LIMITS);
  }
  const src = raw && typeof raw === "object" ? raw : {};
  const num = (v, fallback, min, max) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  };
  return {
    maxFiles: num(src.maxFiles, MEDIA_DEFAULT_LIMITS.maxFiles || 100, 1, 5000),
    maxBytes: num(
      src.maxBytes,
      MEDIA_DEFAULT_LIMITS.maxBytes || 100 * 1024 * 1024,
      1024 * 1024,
      4 * 1024 * 1024 * 1024
    ),
    maxAgeDays: num(src.maxAgeDays, MEDIA_DEFAULT_LIMITS.maxAgeDays || 30, 0, 3650),
    clearOnStartup: typeof src.clearOnStartup === "boolean" ? src.clearOnStartup : false,
  };
}

function sanitizeMediaMeta(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (typeof raw.key !== "string") return null;
  const key = raw.key.trim();
  if (!key || key.length > 1024) return null;
  const size = Number(raw.size);
  const at = Number(raw.at);
  return {
    key,
    mime: typeof raw.mime === "string" ? raw.mime.slice(0, 120) : "",
    kind: typeof raw.kind === "string" ? raw.kind.slice(0, 32) : "file",
    ext: typeof raw.ext === "string" ? raw.ext.slice(0, 16) : "bin",
    size: Number.isFinite(size) && size >= 0 ? size : 0,
    at: Number.isFinite(at) && at > 0 ? at : Date.now(),
  };
}

function sweepMediaUploads() {
  const now = Date.now();
  for (const [id, upload] of Array.from(mediaUploads)) {
    if (now - upload.startedAt > MEDIA_UPLOAD_TTL_MS) mediaUploads.delete(id);
  }
  while (mediaUploads.size >= MEDIA_UPLOAD_MAX) {
    let oldestId = null;
    let oldestAt = Infinity;
    for (const [id, upload] of mediaUploads) {
      if (upload.startedAt < oldestAt) {
        oldestAt = upload.startedAt;
        oldestId = id;
      }
    }
    if (oldestId === null) break;
    mediaUploads.delete(oldestId);
  }
}

async function pruneMedia(db, rawLimits) {
  const limits = sanitizeMediaLimits(rawLimits);
  let all;
  try {
    all = await requestValue(db.transaction("meta", "readonly").objectStore("meta").getAll());
  } catch (_) {
    return false;
  }
  if (!Array.isArray(all) || !all.length) return true;
  all.sort((a, b) => (a.at || 0) - (b.at || 0));

  const now = Date.now();
  const cutoff =
    limits.maxAgeDays > 0 ? now - limits.maxAgeDays * 24 * 60 * 60 * 1000 : null;
  const doomed = [];
  let bytes = 0;
  for (const rec of all) bytes += rec.size || 0;
  let remaining = all.length;
  for (const rec of all) {
    const expired = cutoff !== null && (Number(rec.at) || 0) < cutoff;
    if (expired || remaining > limits.maxFiles || bytes > limits.maxBytes) {
      doomed.push(rec);
      bytes -= rec.size || 0;
      remaining -= 1;
    }
  }
  if (!doomed.length) return true;
  return mediaTransaction(db, "readwrite", (metaStore, blobStore, chunkStore) => {
    for (const rec of doomed) {
      metaStore.delete(rec.key);
      blobStore.delete(rec.key);
      const count = Number(rec.chunkCount) || 0;
      for (let i = 0; i < count; i++) chunkStore.delete(chunkId(rec.key, i));
    }
  });
}

async function clearMediaStore(db) {
  return mediaTransaction(db, "readwrite", (metaStore, blobStore, chunkStore) => {
    metaStore.clear();
    blobStore.clear();
    chunkStore.clear();
  });
}

async function writeChunkedRecord(db, meta, data) {
  const chunks = [];
  for (let i = 0; i < data.length; i += MEDIA_CHUNK_CHARS) {
    chunks.push(data.slice(i, i + MEDIA_CHUNK_CHARS));
  }
  const record = Object.assign({}, meta, { chunked: true, chunkCount: chunks.length });
  const ok = await mediaTransaction(db, "readwrite", (metaStore, blobStore, chunkStore) => {
    metaStore.put(record);
    blobStore.delete(meta.key);
    for (let i = 0; i < chunks.length; i++) {
      chunkStore.put({ id: chunkId(meta.key, i), key: meta.key, index: i, data: chunks[i] });
    }
  });
  return ok;
}

async function handleMediaMessage(message) {
  const type = message.type;

  if (type === "wat-media-clear") {
    const db = await openMediaDb();
    if (!db) return { ok: false, error: "unavailable" };
    const ok = await clearMediaStore(db);
    return { ok, error: ok ? undefined : "clear-failed" };
  }

  if (type === "wat-media-stats") {
    const db = await openMediaDb();
    if (!db) return { ok: false, error: "unavailable" };
    try {
      const all = await requestValue(db.transaction("meta", "readonly").objectStore("meta").getAll());
      let bytes = 0;
      let oldestAt = 0;
      let newestAt = 0;
      for (const rec of all || []) {
        bytes += rec.size || 0;
        const at = Number(rec.at) || 0;
        if (at > 0) {
          if (!oldestAt || at < oldestAt) oldestAt = at;
          if (at > newestAt) newestAt = at;
        }
      }
      return { ok: true, count: (all || []).length, bytes, oldestAt, newestAt };
    } catch (_) {
      return { ok: false, error: "stats-failed" };
    }
  }

  if (type === "wat-media-put-begin") {
    sweepMediaUploads();
    const uploadId = typeof message.uploadId === "string" ? message.uploadId : "";
    if (!MEDIA_UPLOAD_ID_RE.test(uploadId) || mediaUploads.has(uploadId)) {
      return { ok: false, error: "bad-upload" };
    }
    const meta = sanitizeMediaMeta(message.rec);
    const totalChars = Number(message.totalChars);
    const totalChunks = Number(message.totalChunks);
    if (!meta || !Number.isInteger(totalChars) || totalChars <= 0 || totalChars > MEDIA_STORE_DATA_CAP) {
      return { ok: false, error: "bad-rec" };
    }
    if (
      !Number.isInteger(totalChunks) ||
      totalChunks < 1 ||
      totalChunks !== Math.ceil(totalChars / MEDIA_CHUNK_CHARS)
    ) {
      return { ok: false, error: "bad-rec" };
    }
    mediaUploads.set(uploadId, {
      meta,
      totalChars,
      totalChunks,
      next: 0,
      chars: 0,
      chunks: [],
      startedAt: Date.now(),
    });
    return { ok: true };
  }

  if (type === "wat-media-put-chunk") {
    const uploadId = typeof message.uploadId === "string" ? message.uploadId : "";
    const upload = mediaUploads.get(uploadId);
    if (!upload) return { ok: false, error: "bad-upload" };
    const index = Number(message.index);
    const data = message.data;
    const expectedLast = index === upload.totalChunks - 1;
    if (
      !Number.isInteger(index) ||
      index !== upload.next ||
      typeof data !== "string" ||
      !data ||
      data.length > MEDIA_CHUNK_CHARS ||
      upload.chars + data.length > upload.totalChars ||
      !!message.last !== expectedLast
    ) {
      mediaUploads.delete(uploadId);
      return { ok: false, error: "bad-chunk" };
    }
    upload.chunks.push(data);
    upload.chars += data.length;
    upload.next += 1;
    if (!expectedLast) return { ok: true, done: false };

    mediaUploads.delete(uploadId);
    if (upload.chars !== upload.totalChars || upload.next !== upload.totalChunks) {
      return { ok: false, error: "bad-chunk" };
    }
    const db = await openMediaDb();
    if (!db) return { ok: false, error: "unavailable" };
    const full = upload.chunks.join("");
    const ok = await writeChunkedRecord(db, upload.meta, full);
    if (!ok) return { ok: false, error: "put-failed" };
    await pruneMedia(db, message.limits || MEDIA_DEFAULT_LIMITS);
    return { ok: true, done: true };
  }

  if (type === "wat-media-put-abort") {
    const uploadId = typeof message.uploadId === "string" ? message.uploadId : "";
    mediaUploads.delete(uploadId);
    return { ok: true };
  }

  if (type === "wat-media-get-chunk") {
    const key = typeof message.key === "string" ? message.key : "";
    const index = Number(message.index);
    if (!key) return { ok: false, error: "bad-key" };
    if (!Number.isInteger(index) || index < 0) return { ok: false, error: "bad-index" };
    const db = await openMediaDb();
    if (!db) return { ok: false, error: "unavailable" };
    try {
      const meta = await requestValue(db.transaction("meta", "readonly").objectStore("meta").get(key));
      if (!meta) return { ok: false, error: "missing" };
      if (meta.chunked) {
        const count = Number(meta.chunkCount) || 0;
        if (index >= count) return { ok: false, error: "bad-index" };
        const chunk = await requestValue(
          db.transaction("chunks", "readonly").objectStore("chunks").get(chunkId(key, index))
        );
        if (!chunk || typeof chunk.data !== "string") return { ok: false, error: "missing" };
        return { ok: true, index, data: chunk.data, last: index === count - 1 };
      }
      const blobRec = await requestValue(db.transaction("blobs", "readonly").objectStore("blobs").get(key));
      if (!blobRec || typeof blobRec.data !== "string") return { ok: false, error: "missing" };
      const start = index * MEDIA_CHUNK_CHARS;
      if (start >= blobRec.data.length) return { ok: false, error: "bad-index" };
      const data = blobRec.data.slice(start, start + MEDIA_CHUNK_CHARS);
      return { ok: true, index, data, last: start + data.length >= blobRec.data.length };
    } catch (_) {
      return { ok: false, error: "get-failed" };
    }
  }

  const key = typeof message.key === "string" ? message.key : "";
  if (!key && (type === "wat-media-get" || type === "wat-media-has")) {
    return { ok: false, error: "bad-key" };
  }

  if (type === "wat-media-has") {
    const db = await openMediaDb();
    if (!db) return { ok: false, error: "unavailable" };
    try {
      const found = await requestValue(db.transaction("meta", "readonly").objectStore("meta").get(key));
      return { ok: true, found: found !== null };
    } catch (_) {
      return { ok: false, error: "has-failed" };
    }
  }

  if (type === "wat-media-get") {
    const db = await openMediaDb();
    if (!db) return { ok: false, error: "unavailable" };
    try {
      const meta = await requestValue(db.transaction("meta", "readonly").objectStore("meta").get(key));
      if (!meta) return { ok: false, error: "missing" };
      if (meta.chunked) {
        const chunkCount = Number(meta.chunkCount) || 0;
        if (!chunkCount) return { ok: false, error: "missing" };
        return { ok: true, rec: meta, chunked: true, chunkCount };
      }
      const blobRec = await requestValue(db.transaction("blobs", "readonly").objectStore("blobs").get(key));
      if (!blobRec || typeof blobRec.data !== "string") return { ok: false, error: "missing" };
      if (blobRec.data.length > MEDIA_CHUNK_CHARS) {
        return {
          ok: true,
          rec: meta,
          chunked: true,
          chunkCount: Math.ceil(blobRec.data.length / MEDIA_CHUNK_CHARS),
        };
      }
      return { ok: true, rec: Object.assign({}, meta, { data: blobRec.data }) };
    } catch (_) {
      return { ok: false, error: "get-failed" };
    }
  }

  if (type === "wat-media-prune") {
    const db = await openMediaDb();
    if (!db) return { ok: false, error: "unavailable" };
    const ok = await pruneMedia(db, message.limits);
    return { ok, error: ok ? undefined : "prune-failed" };
  }

  if (type === "wat-media-put") {
    const rec = message.rec;
    if (
      !rec ||
      typeof rec !== "object" ||
      typeof rec.key !== "string" ||
      !rec.key ||
      typeof rec.data !== "string" ||
      !rec.data ||
      rec.data.length > MEDIA_CHUNK_CHARS
    ) {
      return { ok: false, error: "bad-rec" };
    }
    const meta = sanitizeMediaMeta(rec);
    if (!meta) return { ok: false, error: "bad-rec" };
    const db = await openMediaDb();
    if (!db) return { ok: false, error: "unavailable" };
    const ok = await mediaTransaction(db, "readwrite", (metaStore, blobStore) => {
      metaStore.put(meta);
      blobStore.put({ key: meta.key, data: rec.data });
    });
    if (!ok) return { ok: false, error: "put-failed" };
    await pruneMedia(db, message.limits || MEDIA_DEFAULT_LIMITS);
    return { ok: true };
  }

  return null;
}

const MEDIA_MESSAGE_TYPES = new Set([
  "wat-media-put",
  "wat-media-put-begin",
  "wat-media-put-chunk",
  "wat-media-put-abort",
  "wat-media-has",
  "wat-media-get",
  "wat-media-get-chunk",
  "wat-media-prune",
  "wat-media-stats",
  "wat-media-clear",
]);

async function mediaStartupMaintenance() {
  if (!SHARED) return;
  try {
    const got = await chrome.storage.sync.get(SHARED.STORAGE_KEY);
    const settings = SHARED.merge(SHARED.DEFAULTS, got[SHARED.STORAGE_KEY]);
    const media = SHARED.sanitizeMedia(settings.media);
    const db = await openMediaDb();
    if (!db) return;
    if (media.clearOnStartup) {
      await clearMediaStore(db);
      return;
    }
    await pruneMedia(db, media);
  } catch (err) {
    console.warn("[WA Web Tweaks] media startup maintenance failed", err);
  }
}

if (chrome.runtime.onStartup && chrome.runtime.onStartup.addListener) {
  chrome.runtime.onStartup.addListener(() => {
    mediaStartupMaintenance();
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;

  if (message.type === "wat-fetch-media") {
    handleFetchMedia(message, sendResponse);
    return true;
  }

  if (MEDIA_MESSAGE_TYPES.has(message.type)) {
    handleMediaMessage(message)
      .then((res) => sendResponse(res || { ok: false, error: "unknown" }))
      .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err).slice(0, 60) }));
    return true;
  }

  return false;
});
