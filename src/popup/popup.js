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

function bindStaticButtons() {
  $("#btn-detect").addEventListener("click", detectChat);
  $("#quick-recovery").addEventListener("click", toggleQuickRecovery);
  $("#btn-bg-save").addEventListener("click", saveBackground);
  $("#btn-bg-clear").addEventListener("click", removeBackgroundForCurrentChat);
  $("#btn-default-bg-save").addEventListener("click", saveDefaultBackground);
  $("#btn-default-bg-clear").addEventListener("click", removeDefaultBackground);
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
