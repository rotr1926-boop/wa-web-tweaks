/**
 * Popup section: backup, diagnostics, status and reset.
 */
"use strict";

async function exportSettings() {
  const note = $("#backup-note");
  try {
    const current = await readSettings();
    const all = await chrome.storage.local.get(null);
    const images = {};
    for (const [key, value] of Object.entries(all || {})) {
      if (key.startsWith(BG_KEY) && typeof value === "string") {
        images[key.slice(BG_KEY.length)] = value;
      }
    }
    const payload = {
      app: "wa-web-tweaks",
      schema: 1,
      version: chrome.runtime.getManifest().version,
      exportedAt: new Date().toISOString(),
      settings: current,
      images,
    };
    downloadBlob(
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
      `wa-web-tweaks-backup-${new Date().toISOString().slice(0, 10)}.json`
    );
    setNote(note, t("popup_exported", "Settings exported."), "ok");
  } catch (err) {
    setNote(
      note,
      t("popup_export_failed", "Export failed: $1", [
        err && err.message ? err.message : t("popup_unknown_error", "unknown error"),
      ]),
      "bad"
    );
  }
}

async function importSettings(file) {
  const note = $("#backup-note");
  if (!file) return;
  try {
    const data = JSON.parse(await readFileText(file));
    const incoming = data && typeof data === "object" ? data.settings : null;
    if (!incoming || typeof incoming !== "object") {
      throw new Error(t("popup_not_backup", "not a WA Web Tweaks backup"));
    }

    const merged = S.merge(S.DEFAULTS, incoming);
    for (const key of ["dark", "deleted", "media", "backgrounds", "ui", "lastSeen", "advanced"]) {
      if (!merged[key] || typeof merged[key] !== "object" || Array.isArray(merged[key])) {
        merged[key] = S.clone(S.DEFAULTS[key]);
      }
    }
    if (typeof merged.deleted.customPattern !== "string") merged.deleted.customPattern = "";
    merged.backgrounds = S.sanitizeBackgrounds(merged.backgrounds);
    merged.media = S.sanitizeMedia(merged.media);
    merged.ui = S.sanitizeUi(merged.ui);

    const imageIds = new Set(
      merged.backgrounds.items.filter((item) => item.type === "image").map((item) => item.id)
    );
    if (merged.backgrounds.default && merged.backgrounds.default.type === "image") {
      imageIds.add(merged.backgrounds.default.id);
    }
    if (data.images && typeof data.images === "object") {
      const writes = {};
      for (const id of imageIds) {
        const url = S.sanitizeImageDataUrl(data.images[id]);
        if (url) writes[BG_KEY + id] = url;
      }
      if (Object.keys(writes).length) await chrome.storage.local.set(writes);
    }

    writeChain = writeChain.catch(() => {}).then(() => writeSettings(merged));
    await writeChain;
    if (!merged.deleted.persistInSession) {
      try {
        await chrome.storage.session.remove("watDeletedCache");
      } catch (_) {
        /* storage.session may be unavailable */
      }
    }
    populateControls();
    updateDependentVisibility();
    stagedImage = null;
    editingId = null;
    const imageInput = $("#bg-image");
    if (imageInput) imageInput.value = "";
    const imageName = $("#bg-image-name");
    if (imageName) imageName.textContent = t("popup_image_none", "none");

    await askContentToReapply(true);
    await refreshBackgroundList();
    await loadDefaultEditor();
    await refreshUsage();
    await refreshDeletedStats();
    await pruneMediaSettings();
    await detectChat();
    setNote(note, t("popup_imported", "Settings imported."), "ok");
  } catch (err) {
    setNote(
      note,
      t("popup_import_failed", "Import failed: $1", [
        err && err.message ? err.message : t("popup_invalid_file", "invalid file"),
      ]),
      "bad"
    );
  }
}

async function showDiagnostics() {
  const box = $("#diag-output");
  box.hidden = false;
  box.textContent = t("popup_collecting", "Collecting…");

  const res = await toTab({ type: "log-diagnostics" });
  if (!res || !res.ok) {
    box.textContent = t(
      "popup_no_wa_tab",
      "No active WhatsApp Web tab, or reload the page."
    );
    return;
  }
  paintDiagnostics(res.report);
}

/**
 * Copy the diagnostics report to the clipboard.
 *
 * Asking someone to read numbers out of a console and paste them by hand is
 * where bug reports get lost, and clicking the blue "View in DevTools" links
 * pastes the extension's own source instead of its output. One click, then paste.
 */
async function copyDiagnostics() {
  const res = await toTab({ type: "diagnostics-summary" });
  if (!res || !res.ok || !res.summary) {
    setNote(
      $("#diag-output"),
      t(
        "popup_copy_diag_unreachable",
        "WhatsApp Web not reachable. Hard-reload the tab (Ctrl+Shift+R) so the extension re-injects."
      ),
      "bad"
    );
    $("#diag-output").hidden = false;
    return;
  }
  const ok = await writeClipboard(res.summary);
  setNote(
    $("#diag-output"),
    ok
      ? t("popup_report_copied", "Report copied. Paste it as-is.")
      : t("popup_clipboard_fail", "Could not reach the clipboard."),
    ok ? "ok" : "bad"
  );
  $("#diag-output").hidden = false;
}

function paintDiagnostics(report) {
  const box = $("#diag-output");
  box.textContent = "";
  const lines = [
    t("popup_diag_extension", "extension  $1", [report.version]),
    t("popup_diag_whatsapp", "WhatsApp    $1", [
      report.waVersion || t("popup_diag_unknown_version", "version not detected"),
    ]),
    t("popup_diag_login", "login       $1", [
      report.loggedIn
        ? t("popup_diag_ok", "ok")
        : t("popup_diag_not_logged_in", "not logged in"),
    ]),
    t("popup_diag_chat", "chat        $1", [
      report.chat
        ? report.chat.label + "  (" + report.chat.source + ")"
        : t("popup_diag_none", "none"),
    ]),
    t("popup_diag_observer", "observer    $1", [
      report.watcherRunning
        ? t("popup_diag_running", "running")
        : t("popup_diag_stopped", "stopped"),
    ]),
    t("popup_diag_messages", "messages   $1 rows · $2 chats", [
      report.counts.messageRows,
      report.counts.chatRows,
    ]),
  ];
  if (report.deleted) {
    const st = report.deleted.stages || {};
    const n = (v) => (v === undefined ? "?" : v);
    lines.push(
      t("popup_diag_cache", "cache      $1 remembered · $2 recovered", [
        n(report.deleted.cached),
        n(report.deleted.recovered),
      ])
    );
    /* Read as a chain: the first number that stays at zero is the broken step. */
    lines.push(
      t(
        "popup_diag_recovery_a",
        "recovery   notices $1 · key $2 · slot $3/$4 · restored $5",
        [n(st.notices), n(st.key), n(st.slot), n(st.slotTries), n(report.deleted.recovered)]
      )
    );
    lines.push(
      t(
        "popup_diag_recovery_b",
        "recovered  repaired $1 · unmatched $2 · historical $3 · live-refused $4 · wrong-chat $5 · no-chat $6",
        [
          n(st.repairs),
          n(report.deleted.unmatched),
          n(st.historical),
          n(st.liveRefused),
          n(st.wrongChatRefused),
          n(st.noChatRefused),
        ]
      )
    );
    /* Same chain logic, one level deeper: when slot-matched is 0 these three say
       which link of it broke. `notice-id` names the shape the last notice row
       carried, because a data-id shape WhatsApp stopped using looks exactly like
       a bug from the outside. */
    lines.push(
      t(
        "popup_diag_nomatch",
        "no-match   no-token $1 · no-pairing $2 · no-cache $3 · pairs-open $4 · notice-id $5",
        [n(st.noToken), n(st.noHint), n(st.noCache), n(st.pendingHints), n(st.noticeShape)]
      )
    );
    lines.push(
      t("popup_diag_ids", "ids        $1 distinct · $2 shared", [
        n(st.noticeTokens),
        n(st.sharedNoticeIds),
      ])
    );
    if (st.directionKnown !== undefined && st.cached && st.directionKnown < st.cached) {
      lines.push(
        t("popup_diag_direction", "direction  unknown on $1 cached entries", [
          st.cached - st.directionKnown,
        ])
      );
    }
  }

  const okCount = report.selectors.filter((s) => s.status === "ok").length;
  lines.push(t("popup_diag_selectors", "selectors  $1/$2 ok", [okCount, report.selectors.length]));

  for (const text of lines) {
    const span = document.createElement("div");
    span.textContent = text;
    box.appendChild(span);
  }

  const missing = report.selectors.filter((s) => s.status !== "ok");
  if (!missing.length) return;

  const head = document.createElement("div");
  head.className = "warn";
  head.textContent = t(
    "popup_diag_missing_selectors",
    "missing selectors (WhatsApp changed its DOM):"
  );
  box.appendChild(head);

  for (const s of missing) {
    const span = document.createElement("div");
    span.className = "bad";
    span.textContent = `  - ${s.name}`;
    box.appendChild(span);
  }

  const hint = document.createElement("div");
  hint.textContent = t("popup_diag_update_selectors", "Update src/content/core/selectors.js");
  box.appendChild(hint);
}

/**
 * Always-visible health check for the dark theme.
 *
 * Rendered on popup open rather than behind the diagnostics button: "the dark mode
 * does nothing" has to be diagnosable in one click, not three.
 */
async function renderDarkStatus() {
  const box = $("#dark-status");
  const res = await toTab({ type: "dark-probe" });
  if (!res || !res.ok) {
    box.hidden = false;
    box.textContent = t("popup_dark_check_no_wa", "Open WhatsApp Web to check the dark mode.");
    return;
  }

  const dark = res.dark;
  const report = await toTab({ type: "diagnostics" });
  const v = report && report.ok ? report.report.darkVerdict : null;

  box.hidden = false;
  box.textContent = "";

  const add = (text, cls) => {
    const span = document.createElement("div");
    if (cls) span.className = cls;
    span.textContent = text;
    box.appendChild(span);
  };

  add(
    t("popup_dark_theme", "theme     $1", [
      dark.themeActive
        ? t("popup_dark_active", "active")
        : t("popup_dark_inactive", "NOT active"),
    ])
  );
  add(
    t("popup_dark_refresh", "refresh   $1/$2 with .dark", [
      dark.colorRefresh.dark,
      dark.colorRefresh.total,
    ])
  );
  add(
    t("popup_dark_sheet", "sheet     $1", [
      dark.ourSheetIndex < 0
        ? t("popup_dark_not_injected", "not injected")
        : t("popup_dark_present", "present ($1/$2)", [
            dark.ourSheetIndex + 1,
            dark.totalSheets,
          ]),
    ])
  );
  const panel =
    dark.painted["#main"] || dark.painted["#pane-side"] || dark.painted["#side"] || "";
  add(t("popup_dark_surface", "surface   $1", [panel]));

  if (v && !v.ok) {
    for (const p of v.problems) add(`· ${p}`, "bad");
  } else if (v && v.ok) {
    add(t("popup_dark_ok", "· dark mode is active and looks correct."), "ok");
  }
}

async function resetAll() {
  if (!confirm(t("popup_reset_confirm", "Reset all settings? Your customisations will be lost."))) {
    return;
  }
  await writeChain.catch(() => {});
  await chrome.storage.sync.remove(S.STORAGE_KEY);
  // Drop any stored background images too.
  try {
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all).filter((k) => k.startsWith(BG_KEY));
    if (keys.length) await chrome.storage.local.remove(keys);
  } catch (_) {
    /* ignore */
  }
  try {
    await chrome.storage.session.clear();
  } catch (_) {
    /* ignore */
  }
  const mediaRes = await toTab({ type: "media-clear" });
  if (!mediaRes || !mediaRes.ok) {
    try {
      await chrome.runtime.sendMessage({ type: "wat-media-clear" });
    } catch (_) {
      /* worker may be unavailable */
    }
  }
  await toTab({ type: "deleted-clear" });
  settings = S.clone(S.DEFAULTS);
  populateControls();
  stagedImage = null;
  stagedDefaultImage = null;
  editingId = null;
  await askContentToReapply(true);
  refreshBackgroundList();
  loadDefaultEditor();
  refreshUsage();
  refreshDeletedStats();
  refreshMediaStats();
  detectChat();
}

async function refreshStatus() {
  const el = $("#wa-status");
  const tab = await activeTab();

  // `toTab` returning null has two very different causes, and telling the user to
  // "open web.whatsapp.com" when they already have it open is worse than saying
  // nothing. Distinguish them by reading the tab URL, which needs the scoped
  // host permission declared in manifest.json.
  const url = tab && typeof tab.url === "string" ? tab.url : "";
  const onWhatsApp = /^https:\/\/web\.whatsapp\.com\//.test(url);

  const res = await toTab({ type: "ping" });
  if (res && res.ok) {
    $("#version").textContent = "v" + res.version;
    el.textContent = t("popup_connected", "Connected to WhatsApp Web");
    el.className = "head__status ok";
    return;
  }

  if (!tab || typeof tab.id !== "number") {
    el.textContent = t("popup_no_tab", "No tab available");
    el.className = "head__status bad";
    return;
  }

  if (onWhatsApp) {
    // WhatsApp is open but the content script did not answer. Almost always the
    // extension was reloaded without reloading the page, so the old (now orphaned)
    // content script is still the only one present.
    el.textContent = t(
      "popup_reload_inject",
      "Reload this tab (Ctrl+Shift+R) to re-inject the extension"
    );
    el.className = "head__status bad";
    return;
  }

  // Without the host permission (or on a restricted page) the URL is unreadable,
  // so this is the honest "cannot tell" case rather than a wrong accusation.
  el.textContent = url
    ? t("popup_open_wa_tab", "Open web.whatsapp.com in this tab")
    : t("popup_open_wa_tab_or_reload", "Open web.whatsapp.com in this tab (or reload it)");
  el.className = "head__status bad";
}
