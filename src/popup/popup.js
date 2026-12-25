/**
 * Popup controller: control binding and initialisation.
 *
 * Loaded last, after core.js and the feature sections, so every helper it wires
 * to has already been defined.
 */
"use strict";

function populateControls() {
  for (const el of $$("[data-setting]")) {
    const value = S.getIn(settings, el.dataset.setting);
    if (el.type === "checkbox") el.checked = !!value;
    else el.value = value ?? "";
  }
  updateDependentVisibility();
}

/**
 * Show/hide sub-sections based on the switch that gates them.
 * data-requires="dark.enabled" → hidden while that setting is false.
 */
function updateDependentVisibility() {
  for (const sub of $$("[data-requires]")) {
    const gate = S.getIn(settings, sub.dataset.requires);
    sub.hidden = !gate;
  }
  const palette = S.getIn(settings, "dark.palette") || "oled";
  for (const el of $$("[data-palette-for]")) {
    const wanted = String(el.dataset.paletteFor || "").split(/\s+/);
    el.hidden = !wanted.includes(palette);
  }
  /* A custom palette owns bubble colours, so the "Pure black bubbles" switch
     does not apply there. */
  const blackBubbles = $("#row-black-bubbles");
  if (blackBubbles) blackBubbles.hidden = palette === "custom";
}

/* Built-in colour presets for the custom palette (users can tweak any picker
   afterwards). */
const PALETTE_PRESETS = {
  red: {
    bg: "#120606",
    surface: "#1f0b0b",
    text: "#f5e8e8",
    accent: "#ff4d4d",
    bubbleOut: "#7a1f1f",
    bubbleIn: "#1a1111",
  },
  blue: {
    bg: "#060b14",
    surface: "#0c1624",
    text: "#e6eef9",
    accent: "#4d9dff",
    bubbleOut: "#1f457a",
    bubbleIn: "#111a26",
  },
  purple: {
    bg: "#0e0614",
    surface: "#190c24",
    text: "#f0e6f9",
    accent: "#b366ff",
    bubbleOut: "#4d1f7a",
    bubbleIn: "#1b1126",
  },
  amber: {
    bg: "#120e05",
    surface: "#211a09",
    text: "#f7f0df",
    accent: "#ffb13d",
    bubbleOut: "#7a531a",
    bubbleIn: "#211b11",
  },
  green: {
    bg: "#05120b",
    surface: "#0a1f14",
    text: "#e6f5ec",
    accent: "#25d366",
    bubbleOut: "#0f5c3a",
    bubbleIn: "#111d16",
  },
};

async function applyPalettePreset(name) {
  const preset = PALETTE_PRESETS[name];
  if (!preset) return;
  await setPath("dark.custom", Object.assign({}, preset));
  for (const key of Object.keys(preset)) {
    const el = $('[data-setting="dark.custom.' + key + '"]');
    if (el) el.value = preset[key];
  }
  updateDependentVisibility();
}

function bindControls() {
  for (const el of $$("[data-setting]")) {
    const path = el.dataset.setting;
    /* Only checkboxes need per-keystroke handling. Text inputs, colour pickers
       and ranges commit on change/blur; writing sync storage on every input
       event raced itself and lost edits. */
    const evt = el.type === "checkbox" ? "input" : "change";

    el.addEventListener(evt, async () => {
      let value;
      if (el.type === "checkbox") value = el.checked;
      else if (el.type === "range" || el.dataset.number) value = Number(el.value);
      else value = el.value;
      if (path === "backgrounds.dim") value = S.clampDim(value, S.DEFAULTS.backgrounds.dim);

      await setPath(path, value);
      updateDependentVisibility();
      if (path === "deleted.persistInSession" && !value) {
        try {
          await chrome.storage.session.remove("watDeletedCache");
        } catch (_) {
          /* storage.session may be unavailable */
        }
      }
      if (path === "deleted.enabled") await refreshDeletedStats();
      if (path.startsWith("media.")) await pruneMediaSettings();
      await askContentToReapply(path.startsWith("backgrounds"));
    });
  }
}

/* ---- image effects labels ------------------------------------------------ */

function updateFxLabels() {
  for (const el of $$("input[type='range'][data-unit]")) {
    const out = $("#" + el.id + "-out");
    if (!out) continue;
    const unit = el.dataset && el.dataset.unit ? el.dataset.unit : "";
    const num = Number(el.value);
    const text = Number.isFinite(num) ? String(num) : String(el.value);
    out.textContent = unit === "%" ? `${text}%` : unit ? `${text} ${unit}` : text;
  }
}

function resetFxFields(prefix) {
  const defaults = {
    blur: 0,
    brightness: 100,
    contrast: 100,
    saturate: 100,
    grayscale: 0,
    sharpen: 0,
  };
  for (const [name, value] of Object.entries(defaults)) {
    const el = $("#" + prefix + name);
    if (el) el.value = String(value);
  }
  updateFxLabels();
}

/* ---- settings search ----------------------------------------------------- */

const SEARCH_ITEM_SELECTOR = ".row, .bg-item, .detect, .actions, .palette-presets";

function normaliseSearchText(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function containsNode(parent, child) {
  if (!parent || !child) return false;
  if (typeof parent.contains === "function") return parent.contains(child);
  let node = child;
  while (node) {
    if (node === parent) return true;
    node = node.parentElement || null;
  }
  return false;
}

function hasHiddenAncestor(el, stop) {
  let node = el.parentElement;
  while (node && node !== stop) {
    if (node.hidden || (node.classList && node.classList.contains("search-hidden"))) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

function restoreSearchState() {
  for (const el of $$(".search-hidden")) el.classList.remove("search-hidden");
  for (const det of $$("details")) {
    if (det.dataset && det.dataset.watSearchWasOpen !== undefined) {
      det.open = det.dataset.watSearchWasOpen === "1";
      delete det.dataset.watSearchWasOpen;
    }
  }
  /* Restore the mode/gate-driven hidden attributes that a search may have
     lifted to reveal a setting hidden by the current selection. */
  if (typeof updateDependentVisibility === "function") updateDependentVisibility();
  if (typeof syncEditor === "function") syncEditor();
  if (typeof syncDefaultEditor === "function") syncDefaultEditor();
}

function renderSettingsSearch(rawQuery) {
  const query = normaliseSearchText(rawQuery);
  const clearBtn = $("#settings-search-clear");
  if (clearBtn) clearBtn.hidden = !query;
  const empty = $("#settings-search-empty");
  const quick = $("#quick-recovery");
  const groups = $$("section.group");

  restoreSearchState();

  if (!query) {
    if (quick) quick.hidden = false;
    if (empty) empty.hidden = true;
    return;
  }

  let anyVisible = false;
  if (quick) {
    const hit = normaliseSearchText(quick.textContent || "").includes(query);
    quick.hidden = !hit;
    if (hit) anyVisible = true;
  }

  for (const group of groups) {
    const items = Array.from(group.querySelectorAll(SEARCH_ITEM_SELECTOR));
    const titleEl = group.querySelector(".group__title");
    const titleMatch =
      !!titleEl && normaliseSearchText(titleEl.textContent || "").includes(query);

    const directHits = new Set();
    for (const item of items) {
      const textHit = normaliseSearchText(item.textContent || "").includes(query);
      if (textHit) directHits.add(item);
      item.classList.toggle("search-hidden", !(titleMatch || textHit));
    }

    // Keep an editor's action buttons (Apply, Remove, Reset effects) visible
    // when any of its settings matched, and let an action bar match on its own
    // text (e.g. "Export settings") too.
    for (const item of items) {
      if (!item.classList || !item.classList.contains("actions")) continue;
      if (!item.classList.contains("search-hidden")) continue;
      const scope = item.parentElement || group;
      const scopeHit = items.some(
        (other) =>
          other !== item &&
          containsNode(scope, other) &&
          !other.classList.contains("search-hidden")
      );
      if (scopeHit) item.classList.remove("search-hidden");
    }

    // Searching should find a setting even when it is hidden by the current
    // type/gate (e.g. "Blur" while the editor is on Colour). Un-hide those
    // ancestors for hits; restoreSearchState() puts them back when cleared.
    for (const item of directHits) {
      let node = item;
      while (node && node !== group) {
        if (node.hidden) node.hidden = false;
        node = node.parentElement || null;
      }
    }

    // Hide containers with nothing visible inside; open matching <details>.
    for (const box of group.querySelectorAll(".sub, .editor, details, .bg-list")) {
      const hasVisible = items.some(
        (el) =>
          containsNode(box, el) &&
          !el.classList.contains("search-hidden") &&
          !el.hidden &&
          !hasHiddenAncestor(el, box)
      );
      box.classList.toggle("search-hidden", !hasVisible);
    }
    for (const det of group.querySelectorAll("details")) {
      if (det.classList.contains("search-hidden")) continue;
      const hasVisible = items.some(
        (el) =>
          containsNode(det, el) &&
          !el.classList.contains("search-hidden") &&
          !el.hidden &&
          !hasHiddenAncestor(el, det)
      );
      if (hasVisible) {
        if (!det.dataset) det.dataset = {};
        if (det.dataset.watSearchWasOpen === undefined) {
          det.dataset.watSearchWasOpen = det.open ? "1" : "0";
          det.open = true;
        }
      }
    }

    const groupVisible = items.some(
      (el) =>
        containsNode(group, el) &&
        !el.classList.contains("search-hidden") &&
        !el.hidden &&
        !hasHiddenAncestor(el, group)
    );
    group.classList.toggle("search-hidden", !groupVisible);
    if (groupVisible) anyVisible = true;
  }

  if (empty) empty.hidden = anyVisible;
}

function initSettingsSearch() {
  const input = $("#settings-search");
  if (!input) return;
  const clearBtn = $("#settings-search-clear");
  const run = () => renderSettingsSearch(input.value || "");
  input.addEventListener("input", run);
  input.addEventListener("search", run);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && input.value) {
      input.value = "";
      run();
      if (typeof e.preventDefault === "function") e.preventDefault();
    }
  });
  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      input.value = "";
      run();
      if (typeof input.focus === "function") input.focus();
    });
  }
}

function bindStaticButtons() {
  $("#btn-detect").addEventListener("click", detectChat);
  $("#quick-recovery").addEventListener("click", toggleQuickRecovery);
  $("#btn-bg-save").addEventListener("click", saveBackground);
  $("#btn-bg-clear").addEventListener("click", removeBackgroundForCurrentChat);
  $("#btn-default-bg-save").addEventListener("click", saveDefaultBackground);
  $("#btn-default-bg-clear").addEventListener("click", removeDefaultBackground);
  for (const el of $$("input[type='range'][data-unit]")) {
    el.addEventListener("input", updateFxLabels);
  }
  $("#btn-bg-fx-reset").addEventListener("click", () => resetFxFields("bg-"));
  $("#btn-default-bg-fx-reset").addEventListener("click", () =>
    resetFxFields("bg-default-")
  );
  for (const btn of $$("[data-palette-preset]")) {
    btn.addEventListener("click", () => applyPalettePreset(btn.dataset.palettePreset));
  }
  $("#btn-copy-recovered").addEventListener("click", copyRecovered);
  $("#btn-download-recovered").addEventListener("click", downloadRecovered);
  $("#btn-clear-cache").addEventListener("click", clearDeletedCache);
  $("#btn-clear-media").addEventListener("click", clearMediaCache);
  $("#btn-diagnostics").addEventListener("click", showDiagnostics);
  $("#btn-copy-diag").addEventListener("click", copyDiagnostics);
  $("#btn-reset").addEventListener("click", resetAll);
  $("#btn-export").addEventListener("click", exportSettings);
  $("#btn-import").addEventListener("click", () => openFilePicker("#import-file", "import"));
  $("#import-file").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    await importSettings(file);
    e.target.value = "";
  });

  $("#bg-type").addEventListener("change", () => {
    // Drop a staged file when leaving the image type, otherwise it would silently
    // be re-attached if the user switched back and clicked Apply without re-picking.
    if ($("#bg-type").value !== "image") {
      stagedImage = null;
      const file = $("#bg-image");
      if (file) file.value = "";
      const name = $("#bg-image-name");
      if (name) name.textContent = t("popup_image_none", "none");
    }
    syncEditor();
  });
  $("#bg-image").addEventListener("change", (e) => onImagePicked(e.target.files[0]));

  /* Visible button in front of the hidden input. */
  $("#btn-bg-image").addEventListener("click", () =>
    openFilePicker("#bg-image", "chat-image")
  );

  $("#bg-default-type").addEventListener("change", () => {
    if ($("#bg-default-type").value !== "image") {
      stagedDefaultImage = null;
      const file = $("#bg-default-image");
      if (file) file.value = "";
      setDefaultImageName(t("popup_image_none", "none"));
    }
    syncDefaultEditor();
  });
  $("#bg-default-image").addEventListener("change", (e) =>
    onDefaultImagePicked(e.target.files[0])
  );
  $("#btn-default-bg-image").addEventListener("click", () =>
    openFilePicker("#bg-default-image", "default-image")
  );
}

function applyLaunchFocus() {
  const focus = popupPageParams().get("focus");
  if (!focus) return;
  const reveal = (el) => {
    if (!el) return;
    if (typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "center" });
    }
    if (typeof el.focus === "function") el.focus();
  };

  if (focus === "chat-image") {
    const type = $("#bg-type");
    if (type) {
      type.value = "image";
      syncEditor();
    }
    setNote(
      $("#bg-note"),
      t(
        "popup_window_picker_image",
        "This window stays open while you choose an image. Pick one, then press Apply."
      ),
      ""
    );
    reveal($("#btn-bg-image"));
    return;
  }
  if (focus === "default-image") {
    const type = $("#bg-default-type");
    if (type) {
      type.value = "image";
      syncDefaultEditor();
    }
    setNote(
      $("#bg-default-note"),
      t(
        "popup_window_picker_image",
        "This window stays open while you choose an image. Pick one, then press Apply."
      ),
      ""
    );
    reveal($("#btn-default-bg-image"));
    return;
  }
  if (focus === "import") {
    setNote(
      $("#backup-note"),
      t(
        "popup_window_picker_import",
        "This window stays open while you choose a backup file."
      ),
      ""
    );
    reveal($("#btn-import"));
  }
}

async function init() {
  if (isStandaloneWindow() && document.documentElement) {
    document.documentElement.classList.add("standalone");
  }
  settings = await readSettings();
  populateControls();
  bindControls();
  bindStaticButtons();
  initSettingsSearch();
  updateFxLabels();

  await refreshStatus();
  await refreshDeletedStats();
  await refreshMediaStats();
  await refreshBackgroundList();
  await refreshUsage();
  await loadDefaultEditor();
  await detectChat();
  await renderBackgroundStatus();
  applyLaunchFocus();
}

init().catch((err) => {
  document.body.textContent = t("popup_error_prefix", "Error: $1", [String(err)]);
});
