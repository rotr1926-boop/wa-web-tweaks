/**
 * Popup shared state and helpers.
 *
 * Loaded as a classic script before the feature sections; the popup's own
 * scripts share the page's global lexical scope, so the settings object and the
 * helpers below are visible to every later section without a module loader.
 */
"use strict";

const S = window.WAT_SHARED;
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const t = (key, fallback, substitutions) => window.WAT_I18N.t(key, fallback, substitutions);

/* DOM is fully parsed by the time this bottom-of-body script runs. */
window.WAT_I18N.localizePage();

/** @type {object} */
let settings = S.clone(S.DEFAULTS);
/** @type {{key:string,label:string,source:string}|null} */
let activeChat = null;
/** Data URL staged by the file input, applied on save. */
let stagedImage = null;
/** Id of the background currently being edited, or null for a new one. */
let editingId = null;
/** Data URL staged by the global default-background editor. */
let stagedDefaultImage = null;

/* ---------------------------------------------------------------- utils */

function setNote(el, text, kind) {
  el.textContent = text || "";
  el.classList.remove("ok", "bad");
  if (kind) el.classList.add(kind);
}

function popupPageParams() {
  try {
    const search = typeof location !== "undefined" && location ? location.search : "";
    return new URLSearchParams(search || "");
  } catch (_) {
    return new URLSearchParams("");
  }
}

function isStandaloneWindow() {
  return popupPageParams().get("standalone") === "1";
}

function popupPageUrl(params) {
  const path =
    chrome.runtime && typeof chrome.runtime.getURL === "function"
      ? chrome.runtime.getURL("src/popup/popup.html")
      : "src/popup/popup.html";
  const query = new URLSearchParams(params).toString();
  return query ? `${path}?${query}` : path;
}

async function activeTab() {
  let own = null;
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    own = tabs && tabs[0] ? tabs[0] : null;
  } catch (_) {
    own = null;
  }
  if (!isStandaloneWindow()) return own;

  // The permanent picker window is itself the active tab in currentWindow,
  // so find the WhatsApp tab in the user's normal browser window instead.
  try {
    const waTabs = await chrome.tabs.query({ url: "https://web.whatsapp.com/*" });
    if (waTabs && waTabs.length) {
      const active = waTabs.filter((tab) => tab.active);
      const pool = active.length ? active : waTabs;
      pool.sort(
        (a, b) => (Number(b.lastAccessed) || 0) - (Number(a.lastAccessed) || 0)
      );
      return pool[0];
    }
  } catch (_) {
    /* fall back to the active tab */
  }
  return own;
}

/**
 * Open a file picker from a persistent extension window.
 *
 * Action popups are destroyed as soon as the native file dialog takes focus on
 * several platforms (notably Linux), so the change event never arrives and the
 * chosen file is lost. A standalone extension window survives the dialog.
 */
function openFilePicker(selector, focus) {
  const input = $(selector);
  if (!input) return;
  if (isStandaloneWindow()) {
    input.click();
    return;
  }
  const fallback = () => {
    try {
      input.click();
    } catch (_) {
      /* ignore */
    }
  };
  try {
    const opened = chrome.windows.create({
      url: popupPageUrl({ standalone: "1", focus }),
      type: "popup",
      width: 400,
      height: 700,
      focused: true,
    });
    if (opened && typeof opened.catch === "function") opened.catch(fallback);
  } catch (_) {
    fallback();
  }
}

/** Send a message to the content script, or resolve null if it is not there. */
async function toTab(message) {
  const tab = await activeTab();
  if (!tab || typeof tab.id !== "number") return null;
  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch (_) {
    // No receiver: either the tab is not WhatsApp Web, or the extension was
    // reloaded and the content script has not re-injected yet.
    return null;
  }
}

async function readSettings() {
  const got = await chrome.storage.sync.get(S.STORAGE_KEY);
  const merged = S.merge(S.DEFAULTS, got[S.STORAGE_KEY]);
  merged.backgrounds = S.sanitizeBackgrounds(merged.backgrounds);
  merged.media = S.sanitizeMedia(merged.media);
  merged.ui = S.sanitizeUi(merged.ui);
  if (merged.dark) merged.dark.custom = S.sanitizePaletteCustom(merged.dark.custom);
  return merged;
}

async function writeSettings(next) {
  next.backgrounds = S.sanitizeBackgrounds(next.backgrounds);
  next.media = S.sanitizeMedia(next.media);
  next.ui = S.sanitizeUi(next.ui);
  if (next.dark) next.dark.custom = S.sanitizePaletteCustom(next.dark.custom);
  settings = next;
  await chrome.storage.sync.set({ [S.STORAGE_KEY]: settings });
}

/* Serialise read-modify-write cycles. Without this, two controls changed in
   quick succession (or a range drag) each read the old object and the later
   write silently drops the earlier change. */
let writeChain = Promise.resolve();

function setPath(path, value) {
  writeChain = writeChain.catch(() => {}).then(async () => {
    const next = S.clone(await readSettings());
    S.setIn(next, path, value);
    await writeSettings(next);
    return next;
  });
  return writeChain;
}

function askContentToReapply(invalidateBackgrounds) {
  return toTab({ type: "reapply", invalidateBackgrounds: !!invalidateBackgrounds });
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function readFileText(file) {
  if (file && typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("read failed"));
    reader.readAsText(file);
  });
}

async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    // Fallback for contexts without clipboard permission (e.g. some Firefox builds).
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (__) {
      return false;
    }
  }
}

function normaliseHex(value) {
  return S.sanitizeColor(value, "#0a0a0a");
}

function formatBytes(bytes) {
  const b = Math.max(0, Number(bytes) || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

const BG_KEY = "watBg:";

async function loadStoredImage(id) {
  try {
    const got = await chrome.storage.local.get(BG_KEY + id);
    return S.sanitizeImageDataUrl(got[BG_KEY + id]);
  } catch (_) {
    return null;
  }
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("decode failed"));
    img.src = src;
  });
}

/**
 * Wallpapers are large and sync storage cannot take them, so shrink before
 * storing: cap the long edge and step the JPEG quality down until the encoded
 * string fits the budget.
 */
async function downscale(file, maxDim = 1920, budgetChars = 2_500_000) {
  const raw = await readFile(file);
  const img = await loadImage(raw);

  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, h);

  let quality = 0.88;
  let out = canvas.toDataURL("image/jpeg", quality);
  while (out.length > budgetChars && quality > 0.4) {
    quality -= 0.08;
    out = canvas.toDataURL("image/jpeg", quality);
  }
  return { dataUrl: out, width: w, height: h };
}
