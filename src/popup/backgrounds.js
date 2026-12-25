/**
 * Popup section: chat detection, per-chat backgrounds and the global default.
 */
"use strict";

function isJidKey(value) {
  return (
    typeof value === "string" &&
    /@(?:c\.us|g\.us|s\.whatsapp\.net|newsletter|lid)$/i.test(value.trim())
  );
}

function normaliseLabel(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Find the background entry for the active chat, including legacy entries saved
 * under the old display-name key before the JID was available, and entries
 * saved by builds that mis-keyed the chat (e.g. the UI-state value "default").
 * A direct key match always wins; otherwise a non-JID entry whose key or label
 * matches the chat is adopted, so pressing Apply/Update re-keys it correctly.
 */
const PLACEHOLDER_IDENTITY_RE =
  /^(?:__unknown__|__default__|default|none|null|undefined|true|false|on|off|yes|no|open|closed|loading|ready|main|panel|chat|chats|conversation|conversations|profile details|contact info|unnamed chat|chat senza nome|\d{1,3})$/i;

function isPlaceholderIdentity(value) {
  const norm = normaliseLabel(value);
  return !norm || PLACEHOLDER_IDENTITY_RE.test(norm);
}

function chatIdentityUsable(chat) {
  return !!(chat && chat.source !== "fallback" && !isPlaceholderIdentity(chat.key));
}

function findChatBackground(chat) {
  if (!chatIdentityUsable(chat)) return null;
  const items = (settings.backgrounds && settings.backgrounds.items) || [];
  const direct = items.find((i) => i.key === chat.key && !isPlaceholderIdentity(i.key));
  if (direct) return direct;
  const norm = normaliseLabel(chat.label);
  if (!norm || isPlaceholderIdentity(norm)) return null;
  return (
    items.find(
      (i) =>
        !isJidKey(i.key) &&
        !isPlaceholderIdentity(i.label) &&
        (normaliseLabel(i.key) === norm || normaliseLabel(i.label) === norm)
    ) || null
  );
}

/* ---- image adaptation + effects (fit, position, blur, sharpness, ...) --- */

const BG_FITS = ["cover", "contain", "fill", "tile"];
const BG_POSITIONS = [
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
const FX_SLIDERS = ["blur", "brightness", "contrast", "saturate", "grayscale", "sharpen"];
const FX_NEUTRAL = {
  blur: 0,
  brightness: 1,
  contrast: 1,
  saturate: 1,
  grayscale: 0,
  sharpen: 0,
};

function readSelect(sel, allowed, fallback) {
  const el = $(sel);
  const v = el ? String(el.value) : "";
  return allowed.includes(v) ? v : fallback;
}

/**
 * Read the six effect sliders of an editor (prefix "bg-" for the current chat
 * editor, "bg-default-" for the default editor) into sanitized field values.
 * UI percentages are converted to CSS factors: brightness 100% → 1.
 */
function readFxFields(prefix) {
  const num = (name, fallback) => {
    const el = $("#" + prefix + name);
    const n = el ? Number(el.value) : NaN;
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    blur: num("blur", 0),
    brightness: num("brightness", 100) / 100,
    contrast: num("contrast", 100) / 100,
    saturate: num("saturate", 100) / 100,
    grayscale: num("grayscale", 0) / 100,
    sharpen: num("sharpen", 0) / 100,
  };
}

/** Fill an editor's effect sliders from a stored entry (or neutral defaults). */
function loadFxFields(prefix, item) {
  const safe = item || FX_NEUTRAL;
  const values = {
    blur: Number.isFinite(safe.blur) ? safe.blur : 0,
    brightness: Number.isFinite(safe.brightness) ? Math.round(safe.brightness * 100) : 100,
    contrast: Number.isFinite(safe.contrast) ? Math.round(safe.contrast * 100) : 100,
    saturate: Number.isFinite(safe.saturate) ? Math.round(safe.saturate * 100) : 100,
    grayscale: Number.isFinite(safe.grayscale) ? Math.round(safe.grayscale * 100) : 0,
    sharpen: Number.isFinite(safe.sharpen) ? Math.round(safe.sharpen * 100) : 0,
  };
  for (const name of FX_SLIDERS) {
    const el = $("#" + prefix + name);
    if (el) el.value = String(values[name]);
  }
  if (typeof updateFxLabels === "function") updateFxLabels();
}

/* ---- global default background ------------------------------------------ */

function defaultBackground() {
  return (settings.backgrounds && settings.backgrounds.default) || null;
}

function syncDefaultEditor() {
  const typeEl = $("#bg-default-type");
  const type = typeEl ? typeEl.value : "color";
  for (const row of $$("[data-default-bg-for]")) {
    const types = String(row.dataset.defaultBgFor || "").split(/\s+/);
    row.hidden = !types.includes(type);
  }
  const clear = $("#btn-default-bg-clear");
  if (clear) clear.disabled = !defaultBackground();
  const save = $("#btn-default-bg-save");
  if (save) {
    const existing = defaultBackground();
    const keepImage = !!(existing && existing.type === "image");
    save.disabled = false;
    save.title =
      type === "image" && !stagedDefaultImage && !keepImage
        ? t("popup_bg_pick_image_first", "Pick an image first")
        : "";
  }
}

function setDefaultImageName(text) {
  const name = $("#bg-default-image-name");
  if (name) name.textContent = text;
}

/** Fill the global default editor from stored settings. */
async function loadDefaultEditor() {
  const existing = defaultBackground();
  if (!existing) {
    const typeEl = $("#bg-default-type");
    if (typeEl) typeEl.value = "color";
    const colorEl = $("#bg-default-color");
    if (colorEl) colorEl.value = "#0a0a0a";
    const fitEl = $("#bg-default-fit");
    if (fitEl) fitEl.value = "cover";
    const posEl = $("#bg-default-position");
    if (posEl) posEl.value = "center";
    loadFxFields("bg-default-", null);
    const gradEl = $("#bg-default-gradient");
    if (gradEl) gradEl.value = "";
    setDefaultImageName(t("popup_image_none", "none"));
    const fileEl = $("#bg-default-image");
    if (fileEl) fileEl.value = "";
    stagedDefaultImage = null;
    setNote($("#bg-default-note"), "", "");
    syncDefaultEditor();
    return;
  }

  const safe = S.sanitizeBackgroundItem(existing);
  const typeEl = $("#bg-default-type");
  if (typeEl) typeEl.value = safe ? safe.type : "color";
  if (safe && (safe.type === "color" || safe.type === "none")) {
    const colorEl = $("#bg-default-color");
    if (colorEl) colorEl.value = normaliseHex(safe.value);
  }
  if (safe && safe.type === "gradient") {
    const gradEl = $("#bg-default-gradient");
    if (gradEl) gradEl.value = S.sanitizeGradient(safe.value) || "";
  }
  const fitEl = $("#bg-default-fit");
  if (fitEl) {
    fitEl.value = safe && BG_FITS.includes(safe.fit) ? safe.fit : "cover";
  }
  const posEl = $("#bg-default-position");
  if (posEl) {
    posEl.value =
      safe && BG_POSITIONS.includes(safe.position) ? safe.position : "center";
  }
  loadFxFields("bg-default-", safe);

  if (safe && safe.type === "image") {
    stagedDefaultImage = null;
    const url = await loadStoredImage(S.DEFAULT_BG_ID);
    if (url) {
      stagedDefaultImage = url;
      setDefaultImageName(t("popup_bg_image_saved", "image already saved"));
    } else {
      setDefaultImageName(t("popup_image_none", "none"));
    }
  } else {
    stagedDefaultImage = null;
    setDefaultImageName(t("popup_image_none", "none"));
  }
  syncDefaultEditor();
}

async function onDefaultImagePicked(file) {
  const note = $("#bg-default-note");
  if (!file) return;
  if (!/^image\//.test(file.type)) {
    setNote(note, t("popup_select_image_file", "Select an image file."), "bad");
    return;
  }
  setNote(note, t("popup_processing", "Processing…"), "");
  try {
    const { dataUrl, width, height } = await downscale(file);
    stagedDefaultImage = dataUrl;
    setDefaultImageName(`${file.name} · ${width}×${height}`);
    setNote(
      note,
      t("popup_image_ready", "Image ready. Press $1.", [
        t("popup_verb_apply", "Apply"),
      ]),
      "ok"
    );
  } catch (err) {
    setNote(note, t("popup_image_read_failed", "Could not read the image."), "bad");
  }
  syncDefaultEditor();
}

function readDefaultEditorValue() {
  const type = $("#bg-default-type").value;
  if (type === "color") return normaliseHex($("#bg-default-color").value);
  if (type === "gradient") return S.sanitizeGradient($("#bg-default-gradient").value) || "";
  if (type === "image") return "";
  return "#000000";
}

async function saveDefaultBackground() {
  const note = $("#bg-default-note");
  const typeEl = $("#bg-default-type");
  const type = typeEl ? typeEl.value : "color";
  const previous = defaultBackground();
  const keepExistingImage =
    type === "image" && !stagedDefaultImage && previous && previous.type === "image";
  if (type === "image" && !stagedDefaultImage && !keepExistingImage) {
    setNote(note, t("popup_choose_image_first", "Choose an image first."), "bad");
    return;
  }
  const gradEl = $("#bg-default-gradient");
  if (type === "gradient" && !S.sanitizeGradient(gradEl ? gradEl.value : "")) {
    setNote(note, t("popup_enter_gradient", "Enter a valid CSS gradient."), "bad");
    return;
  }
  const safeImage =
    type === "image" && stagedDefaultImage ? S.sanitizeImageDataUrl(stagedDefaultImage) : null;
  if (type === "image" && stagedDefaultImage && !safeImage) {
    setNote(note, t("popup_image_read_failed", "Could not read the image."), "bad");
    return;
  }

  const fx = type === "image" ? readFxFields("bg-default-") : Object.assign({}, FX_NEUTRAL);
  const entry = S.sanitizeDefaultBackground({
    id: S.DEFAULT_BG_ID,
    key: S.DEFAULT_BG_KEY,
    label: t("popup_bg_default_label", "Default (all chats)"),
    type,
    value: readDefaultEditorValue(),
    fit: readSelect("#bg-default-fit", BG_FITS, "cover"),
    position: readSelect("#bg-default-position", BG_POSITIONS, "center"),
    ...fx,
    at: Date.now(),
  });
  if (!entry) {
    setNote(note, t("popup_enter_gradient", "Enter a valid CSS gradient."), "bad");
    return;
  }

  if (previous && previous.type === "image" && type !== "image") {
    try {
      await chrome.storage.local.remove(BG_KEY + S.DEFAULT_BG_ID);
    } catch (_) {
      /* ignore */
    }
  }
  if (type === "image" && safeImage) {
    try {
      await chrome.storage.local.set({ [BG_KEY + S.DEFAULT_BG_ID]: safeImage });
    } catch (err) {
      const quota = err && /quota|exceeded/i.test(String(err.message || err)) ? true : false;
      const kb = Math.round(String(stagedDefaultImage).length / 1024);
      setNote(
        note,
        quota
          ? t("popup_image_too_large", "Image too large to store ($1 KB). Pick a smaller file.", [kb])
          : t("popup_image_store_failed", "Could not store the image ($1 KB): $2", [
              kb,
              err && err.message ? err.message : t("popup_unknown_error", "unknown error"),
            ]),
        "bad"
      );
      return;
    }
  }

  await setPath("backgrounds.default", entry);
  if (type === "image" && !safeImage) stagedDefaultImage = previous ? stagedDefaultImage : null;
  if (type !== "image") stagedDefaultImage = null;
  await askContentToReapply(true);
  refreshBackgroundList();
  setNote(note, t("popup_default_bg_applied", "Default background applied."), "ok");
  syncDefaultEditor();
  renderBackgroundStatus();
}

async function removeDefaultBackground() {
  const note = $("#bg-default-note");
  if (!defaultBackground()) return;
  try {
    await chrome.storage.local.remove(BG_KEY + S.DEFAULT_BG_ID);
  } catch (_) {
    /* ignore */
  }
  await setPath("backgrounds.default", null);
  stagedDefaultImage = null;
  await askContentToReapply(true);
  refreshBackgroundList();
  await loadDefaultEditor();
  setNote(note, t("popup_default_bg_removed", "Default background removed."), "ok");
  renderBackgroundStatus();
}

/**
 * Reports why a background is or is not appearing.
 *
 * Sits next to the image picker rather than in Advanced: if someone picks an image
 * and nothing happens, this is the first thing to read.
 */
let bgStatusTimer = 0;

async function renderBackgroundStatus() {
  const box = $("#bg-status");
  const res = await toTab({ type: "backgrounds-probe" });
  if (!res || !res.ok) {
    box.hidden = false;
    box.textContent = t(
      "popup_bg_probe_no_chat",
      "Open a chat in WhatsApp Web to check the background."
    );
    return;
  }

  const r = res.report;
  box.hidden = false;
  box.textContent = "";

  const add = (text, cls) => {
    const span = document.createElement("div");
    if (cls) span.className = cls;
    span.textContent = text;
    box.appendChild(span);
  };

  add(
    t("popup_bg_report_chat", "chat      $1", [
      r.chatLabel || t("popup_bg_report_none_detected", "none detected"),
    ])
  );
  add(
    t("popup_bg_report_entry", "entry     $1", [
      r.entryFound
        ? `${r.entryType} (${r.entryId})`
        : t("popup_bg_report_none_chat", "none for this chat"),
    ])
  );
  if (r.entrySource === "default") {
    add(t("popup_bg_report_default_source", "source    global default fallback"));
  } else if (r.entrySource === "legacy") {
    add(t("popup_bg_report_legacy_source", "source    legacy name-matched entry"));
  }
  add(
    t("popup_bg_report_target", "target    $1", [
      r.paintHostSelector || t("popup_bg_report_no_element", "(no element matched)"),
    ])
  );
  add(
    t("popup_bg_report_painted", "painted   $1", [
      r.paintPending
        ? t("popup_bg_applying", "applying…")
        : r.applied
          ? t("popup_bg_report_yes", "yes")
          : t("popup_bg_report_no", "no"),
    ])
  );
  // The paint is one debounced pass plus a storage.local round trip behind the
  // probe. Come back once and report the settled state instead of a scary
  // "never set" for the fraction of a second where nothing is on screen yet.
  if (r.paintPending) {
    clearTimeout(bgStatusTimer);
    bgStatusTimer = setTimeout(renderBackgroundStatus, 500);
  }
  if (r.layersFound > 0) {
    add(
      t("popup_bg_report_layers", "layers    $1 found, $2 hidden", [
        r.layersFound,
        r.layersHidden,
      ])
    );
  }
  if (r.entryType === "image") {
    const imageState = r.imageInStorage
      ? t("popup_bg_report_stored", "stored, $1 KB", [r.storedKb])
      : t("popup_bg_report_not_stored", "NOT in storage");
    add(t("popup_bg_report_image", "image     $1", [imageState]));
    if (r.imageShape !== "none") add(t("popup_bg_report_css", "css       $1", [r.imageShape]));
  }

  for (const p of r.problems) add(`· ${p}`, "bad");
  if (!r.problems.length) {
    add(t("popup_bg_report_ok", "· background is applied as configured."), "ok");
  }
}

async function detectChat() {
  const nameEl = $("#bg-chat-name");
  const keyEl = $("#bg-chat-key");

  const res = await toTab({ type: "identify-chat" });
  activeChat = res && res.ok ? res.chat : null;

  if (!chatIdentityUsable(activeChat)) {
    activeChat = null;
    nameEl.textContent = t("popup_no_chat_open", "no chat open");
    keyEl.textContent = "";
    setNote(
      $("#bg-note"),
      t("popup_bg_prompt", "Open a conversation in WhatsApp Web and press Detect."),
      ""
    );
    syncEditor();
    return;
  }

  nameEl.textContent = activeChat.label;
  keyEl.textContent = activeChat.key;
  setNote($("#bg-note"), "");

  // Pre-fill the editor with the existing background for this chat, if any
  // (including a legacy display-name entry that has not been migrated yet).
  const existing = findChatBackground(activeChat);
  editingId = existing ? existing.id : null;

  if (existing) {
    $("#bg-type").value = existing.type;
    if (existing.type === "color" || existing.type === "none") {
      $("#bg-color").value = normaliseHex(existing.value);
    }
    if (existing.type === "gradient") {
      $("#bg-gradient").value = S.sanitizeGradient(existing.value) || "";
    }
    $("#bg-fit").value = BG_FITS.includes(existing.fit) ? existing.fit : "cover";
    const posEl = $("#bg-position");
    if (posEl) {
      posEl.value = BG_POSITIONS.includes(existing.position) ? existing.position : "center";
    }
    loadFxFields("bg-", existing);
    if (existing.type === "image") {
      stagedImage = null;
      const url = await loadStoredImage(existing.id);
      if (url) {
        stagedImage = url;
        $("#bg-image-name").textContent = t("popup_bg_image_saved", "image already saved");
      }
    }
  } else {
    editingId = null;
    stagedImage = null;
    $("#bg-fit").value = "cover";
    const posEl = $("#bg-position");
    if (posEl) posEl.value = "center";
    loadFxFields("bg-", null);
    $("#bg-image-name").textContent = t("popup_image_none", "none");
  }

  syncEditor();
}

function syncEditor() {
  const type = $("#bg-type").value;
  // data-bg-for takes a space-separated list, because a row can apply to more than
  // one type (the Fit row is used by both image and gradient backgrounds).
  for (const row of $$("[data-bg-for]")) {
    const types = row.dataset.bgFor.split(/\s+/);
    row.hidden = !types.includes(type);
  }
  const save = $("#btn-bg-save");
  const clear = $("#btn-bg-clear");
  save.disabled = !activeChat;
  clear.disabled = !activeChat || !findChatBackground(activeChat);
  save.textContent = editingId
    ? t("popup_bg_update", "Update background")
    : t("popup_apply_chat", "Apply to this chat");
  save.title =
    type === "image" && !stagedImage ? t("popup_bg_pick_image_first", "Pick an image first") : "";

  /* A greyed-out Apply with no explanation is the reason this looked broken. */
  const warn = $("#bg-nowarn");
  if (warn) warn.hidden = !!activeChat;
}

async function onImagePicked(file) {
  const note = $("#bg-note");
  if (!file) return;
  if (!/^image\//.test(file.type)) {
    setNote(note, t("popup_select_image_file", "Select an image file."), "bad");
    return;
  }
  setNote(note, t("popup_processing", "Processing…"), "");
  try {
    const { dataUrl, width, height } = await downscale(file);
    stagedImage = dataUrl;
    $("#bg-image-name").textContent = `${file.name} · ${width}×${height}`;
    const verb = editingId ? t("popup_verb_update", "Update") : t("popup_verb_apply", "Apply");
    setNote(note, t("popup_image_ready", "Image ready. Press $1.", [verb]), "ok");
  } catch (err) {
    setNote(note, t("popup_image_read_failed", "Could not read the image."), "bad");
  }
}

function readEditorValue() {
  const type = $("#bg-type").value;
  if (type === "color") return normaliseHex($("#bg-color").value);
  if (type === "gradient") return S.sanitizeGradient($("#bg-gradient").value) || "";
  if (type === "image") return "";
  return "#000000";
}

async function saveBackground() {
  const note = $("#bg-note");
  if (!chatIdentityUsable(activeChat)) {
    setNote(note, t("popup_no_chat_detected", "No chat detected."), "bad");
    return;
  }
  const type = $("#bg-type").value;
  const previousItem = editingId
    ? settings.backgrounds.items.find((i) => i.id === editingId) || null
    : null;
  const keepExistingImage =
    type === "image" && !stagedImage && previousItem && previousItem.type === "image";
  if (type === "image" && !stagedImage && !keepExistingImage) {
    setNote(note, t("popup_choose_image_first", "Choose an image first."), "bad");
    return;
  }
  if (type === "gradient" && !S.sanitizeGradient($("#bg-gradient").value)) {
    setNote(note, t("popup_enter_gradient", "Enter a valid CSS gradient."), "bad");
    return;
  }
  const safeImage =
    type === "image" && stagedImage ? S.sanitizeImageDataUrl(stagedImage) : null;
  if (type === "image" && stagedImage && !safeImage) {
    setNote(note, t("popup_image_read_failed", "Could not read the image."), "bad");
    return;
  }

  const items = settings.backgrounds.items.slice();
  const id = editingId || "bg-" + Date.now().toString(36);
  const fx = type === "image" ? readFxFields("bg-") : Object.assign({}, FX_NEUTRAL);
  const entry = S.sanitizeBackgroundItem({
    id,
    key: activeChat.key,
    label: activeChat.label,
    type,
    value: readEditorValue(),
    fit: readSelect("#bg-fit", BG_FITS, "cover"),
    position: readSelect("#bg-position", BG_POSITIONS, "center"),
    ...fx,
    at: Date.now(),
  });
  if (!entry) {
    setNote(note, t("popup_enter_gradient", "Enter a valid CSS gradient."), "bad");
    return;
  }

  // Reuse the existing row when editing, otherwise append.
  const idx = items.findIndex((i) => i.id === id);
  const previous = idx >= 0 ? items[idx] : null;
  if (idx >= 0) items[idx] = entry;
  else items.push(entry);

  // Switching an entry away from an image used to leave the data URL orphaned
  // in storage.local forever (and counted against the quota).
  if (previous && previous.type === "image" && type !== "image") {
    try {
      await chrome.storage.local.remove(BG_KEY + id);
    } catch (_) {
      /* ignore */
    }
  }

  if (type === "image" && safeImage) {
    try {
      await chrome.storage.local.set({ [BG_KEY + id]: safeImage });
    } catch (err) {
      // chrome.storage.local allows roughly 10 MB total, counted per character,
      // so an oversized wallpaper is the usual cause here. Say which it was rather
      // than failing with one vague sentence.
      const quota =
        err && /quota|exceeded/i.test(String(err.message || err)) ? true : false;
      const kb = Math.round(String(stagedImage).length / 1024);
      setNote(
        note,
        quota
          ? t("popup_image_too_large", "Image too large to store ($1 KB). Pick a smaller file.", [kb])
          : t(
              "popup_image_store_failed",
              "Could not store the image ($1 KB): $2",
              [kb, err && err.message ? err.message : t("popup_unknown_error", "unknown error")]
            ),
        "bad"
      );
      return;
    }
  }

  await setPath("backgrounds.items", items);
  editingId = id;
  await askContentToReapply(true);
  refreshBackgroundList();
  setNote(note, t("popup_bg_applied", 'Background applied to "$1".', [activeChat.label]), "ok");
  syncEditor();
  renderBackgroundStatus();
}

async function removeBackgroundForCurrentChat() {
  if (!activeChat) return;
  const items = settings.backgrounds.items.slice();
  const found = findChatBackground(activeChat);
  if (!found) return;

  try {
    await chrome.storage.local.remove(BG_KEY + found.id);
  } catch (_) {
    /* ignore */
  }
  await setPath(
    "backgrounds.items",
    items.filter((i) => i.id !== found.id)
  );
  editingId = null;
  stagedImage = null;
  $("#bg-image-name").textContent = t("popup_image_none", "none");
  await askContentToReapply(true);
  refreshBackgroundList();
  setNote($("#bg-note"), t("popup_bg_removed", "Background removed."), "ok");
  syncEditor();
  renderBackgroundStatus();
}

function swatchFor(item) {
  if (item.type === "image") return "#0a0a0a center/cover no-repeat";
  if (item.type === "gradient") {
    const gradient = S.sanitizeGradient(item.value);
    return gradient ? `${gradient} center/cover no-repeat` : "#0a0a0a";
  }
  return S.sanitizeColor(item.value, "#000000");
}

async function refreshBackgroundList() {
  const list = $("#bg-list");
  list.textContent = "";
  const items = settings.backgrounds.items || [];
  const fallback = defaultBackground();
  const rows = [];
  if (fallback) rows.push({ item: fallback, isDefault: true });
  for (const item of items) rows.push({ item, isDefault: false });

  if (!rows.length) {
    const empty = document.createElement("div");
    empty.className = "bg-empty";
    empty.textContent = t("popup_no_backgrounds", "No backgrounds configured.");
    list.appendChild(empty);
    return;
  }

  for (const { item, isDefault } of rows) {
    const row = document.createElement("div");
    row.className = "bg-item";

    const sw = document.createElement("div");
    sw.className = "bg-item__swatch";
    sw.style.background = swatchFor(item);

    const name = document.createElement("div");
    name.className = "bg-item__name";
    name.textContent = isDefault
      ? item.label || t("popup_bg_default_label", "Default (all chats)")
      : item.label || item.key;
    name.title = isDefault ? S.DEFAULT_BG_KEY : item.key;

    const type = document.createElement("div");
    type.className = "bg-item__type";
    type.textContent = t("popup_bg_type_" + item.type, item.type);

    const del = document.createElement("button");
    del.className = "ghost";
    del.textContent = "✕";
    del.title = t("popup_remove", "Remove");
    del.addEventListener("click", async () => {
      if (isDefault) {
        await removeDefaultBackground();
        refreshBackgroundList();
        return;
      }
      try {
        await chrome.storage.local.remove(BG_KEY + item.id);
      } catch (_) {
        /* ignore */
      }
      await setPath(
        "backgrounds.items",
        settings.backgrounds.items.filter((i) => i.id !== item.id)
      );
      if (editingId === item.id) {
        editingId = null;
        stagedImage = null;
        $("#bg-image-name").textContent = t("popup_image_none", "none");
      }
      await askContentToReapply(true);
      refreshBackgroundList();
      syncEditor();
    });

    row.append(sw, name, type, del);
    list.appendChild(row);
  }
}

async function refreshUsage() {
  const res = await toTab({ type: "backgrounds-usage" });
  const el = $("#bg-usage");
  if (!res || !res.ok) {
    el.textContent = "";
    return;
  }
  const kb = Math.round(res.bytes / 1024);
  el.textContent = kb > 0 ? t("popup_saved_images", "Saved images: $1 KB", [kb]) : "";
}
