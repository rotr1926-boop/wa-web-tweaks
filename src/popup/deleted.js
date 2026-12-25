/**
 * Popup section: deleted-message recovery.
 */
"use strict";

async function refreshDeletedStats() {
  const box = $("#deleted-stats");
  const res = await toTab({ type: "deleted-list" });
  const recovered = res && res.ok && Array.isArray(res.recovered) ? res.recovered : [];

  renderQuickRecovery(res && res.ok ? res : null);
  renderRecoveredRecent(recovered);

  if (!res || !res.ok) {
    box.textContent = t("popup_open_wa_feature", "Open WhatsApp Web to use this feature.");
    return;
  }
  const bits = [t("popup_remembered", "$1 messages remembered", [res.cached || 0])];
  if (recovered.length) bits.push(t("popup_recovered_count", "$1 recovered", [recovered.length]));

  /* Per-stage counters. "Nothing is being recovered" has four different causes
     and they need different fixes, so never collapse them into one number. */
  const s = res.stats;
  if (s) {
    bits.push(t("popup_notices_seen", "notices seen $1", [s.notices || 0]));
    if (s.key !== undefined) bits.push(t("popup_key_matched", "key-matched $1", [s.key]));
    if (s.slot !== undefined) bits.push(t("popup_slot_matched", "slot-matched $1", [s.slot]));
    /* A notice whose message was already deleted before the extension saw the
       chat is not a failure — it is the bulk of the notices in a chat with
       history, and counting it as "unmatched" used to bury the real numbers. */
    if (s.historical) bits.push(t("popup_historical", "historical $1", [s.historical]));
    if (s.liveRefused) bits.push(t("popup_live_refused", "live-refused $1", [s.liveRefused]));
    if (s.unmatched) bits.push(t("popup_unmatched_tag", "unmatched $1", [s.unmatched]));
    /* Why a notice had nothing to claim. "Nothing is being recovered" is one
       symptom with three unrelated causes, and the fix is different for each:
       no token means the row is invisible to the sequence, no pairing means the
       diff did not see the removal, no-cache means the message was never
       remembered while it was still on screen. Shown only when non-zero. */
    if (s.noToken) bits.push(t("popup_no_token", "no-token $1", [s.noToken]));
    if (s.noHint) bits.push(t("popup_no_pairing", "no-pairing $1", [s.noHint]));
    if (s.noCache) bits.push(t("popup_no_cache", "no-cache $1", [s.noCache]));
    /* Media bytes are read while the row is on screen; once it is deleted the
       blob URL is revoked and the message is unrecoverable, so a give-up count
       here means photos/files that were never captured while readable. */
    if (s.mediaGaveUp) bits.push(t("popup_media_gaveup", "media gave-up $1", [s.mediaGaveUp]));
    if (s.mediaCaptured) bits.push(t("popup_media_ok", "media ok $1", [s.mediaCaptured]));
    if (
      typeof s.directionKnown === "number" &&
      typeof s.cached === "number" &&
      s.directionKnown < s.cached
    ) {
      bits.push(
        t(
          "popup_direction_unknown",
          "direction unknown $1 (bubble selector needs updating)",
          [s.cached - s.directionKnown]
        )
      );
    }
  }
  box.textContent = bits.join(" · ");
}

/** The five most recent recoveries, so the popup is useful without copying. */
function renderRecoveredRecent(recovered) {
  const box = $("#deleted-recent");
  if (!box) return;
  box.textContent = "";
  const items = recovered.slice(0, 5);
  box.hidden = !items.length;

  for (const item of items) {
    const row = document.createElement("div");
    row.className = "recovered-item";

    const text = document.createElement("div");
    text.className = "recovered-item__text";
    text.textContent = item.text || t("popup_media_only", "(media only)");
    text.title = item.text || "";

    const meta = document.createElement("div");
    meta.className = "recovered-item__meta";
    const when = item.restoredAt ? new Date(item.restoredAt) : null;
    const stamp = when && !Number.isNaN(when.getTime()) ? when.toLocaleString() : "";
    meta.textContent = [item.chat || t("popup_chat_fallback", "Chat"), stamp]
      .filter(Boolean)
      .join(" · ");

    row.append(text, meta);
    box.appendChild(row);
  }
}

/**
 * Mirror the recovery switch onto the top strip. `stats` is null when WhatsApp
 * is unreachable, which is reported as a distinct state rather than a bare "on":
 * a switch that claims to be running while nothing can reach the page is worse
 * than no switch at all.
 */
function renderQuickRecovery(stats) {
  const btn = $("#quick-recovery");
  const state = $("#quick-recovery-state");
  if (!btn || !state) return;

  const on = !!S.getIn(settings, "deleted.enabled");
  btn.setAttribute("aria-pressed", on ? "true" : "false");

  if (!on) {
    state.textContent = t("popup_quick_off_state", "Off — nothing is being remembered");
    return;
  }
  if (!stats) {
    state.textContent = t("popup_quick_unreachable", "On — WhatsApp not reachable");
    return;
  }
  const bits = [t("popup_quick_remembered", "$1 remembered", [stats.cached || 0])];
  const recovered = Array.isArray(stats.recovered) ? stats.recovered : [];
  if (recovered.length) bits.push(t("popup_recovered_count", "$1 recovered", [recovered.length]));
  state.textContent = bits.join(" · ");
}

async function toggleQuickRecovery() {
  const next = !S.getIn(settings, "deleted.enabled");
  await setPath("deleted.enabled", next);
  populateControls();
  await refreshDeletedStats();
  await askContentToReapply(false);
}

async function copyRecovered() {
  const note = $("#deleted-note");
  const res = await toTab({ type: "deleted-list" });
  if (!res || !res.ok) {
    setNote(note, t("popup_wa_unreachable", "WhatsApp Web not reachable."), "bad");
    return;
  }
  const recovered = Array.isArray(res.recovered) ? res.recovered : [];
  if (!recovered.length) {
    setNote(note, t("popup_no_recovered", "No messages recovered yet."), "");
    return;
  }
  const text = res.asText || "";
  const ok = await writeClipboard(text);
  setNote(
    note,
    ok
      ? t("popup_copied", "Copied $1 messages.", [recovered.length])
      : t("popup_copy_failed", "Copy failed."),
    ok ? "ok" : "bad"
  );
}

async function downloadRecovered() {
  const note = $("#deleted-note");
  const res = await toTab({ type: "deleted-list" });
  if (!res || !res.ok) {
    setNote(note, t("popup_wa_unreachable", "WhatsApp Web not reachable."), "bad");
    return;
  }
  const recovered = Array.isArray(res.recovered) ? res.recovered : [];
  if (!recovered.length || !res.asText) {
    setNote(note, t("popup_no_recovered", "No messages recovered yet."), "");
    return;
  }
  downloadBlob(
    new Blob([res.asText], { type: "text/plain;charset=utf-8" }),
    `wa-web-tweaks-recovered-${new Date().toISOString().slice(0, 10)}.txt`
  );
  setNote(note, t("popup_downloaded", "Downloaded $1 messages.", [recovered.length]), "ok");
}

async function refreshMediaStats() {
  const box = $("#media-stats");
  if (!box) return;
  const detail = $("#media-detail");
  let res = null;
  try {
    res = await chrome.runtime.sendMessage({ type: "wat-media-stats" });
  } catch (_) {
    res = null;
  }
  if (!res || !res.ok) {
    box.textContent = t("popup_media_cache_unavailable", "Media cache unavailable.");
    if (detail) detail.textContent = "";
    return;
  }
  box.textContent = t("popup_media_cache_stats", "Media cache: $1 files · $2", [
    res.count || 0,
    formatBytes(res.bytes || 0),
  ]);
  if (!detail) return;
  const parts = [];
  if (res.oldestAt) {
    const when = new Date(res.oldestAt);
    if (!Number.isNaN(when.getTime())) {
      parts.push(
        t("popup_media_oldest", "Oldest cached item: $1", [when.toLocaleString()])
      );
    }
  }
  const limits = S.sanitizeMedia(settings.media);
  const age =
    limits.maxAgeDays > 0
      ? t("popup_media_age_days", "$1 days", [limits.maxAgeDays])
      : t("popup_media_age_never", "no expiry");
  parts.push(
    t("popup_media_limits_summary", "Limits: $1 files · $2 · $3", [
      limits.maxFiles,
      formatBytes(limits.maxBytes),
      age,
    ])
  );
  detail.textContent = parts.join(" · ");
}

/** Re-apply the configured count/size/age limits to what is already cached. */
async function pruneMediaSettings() {
  const limits = S.sanitizeMedia(settings.media);
  try {
    await chrome.runtime.sendMessage({ type: "wat-media-prune", limits });
  } catch (_) {
    /* worker may be unavailable */
  }
  await refreshMediaStats();
}

async function clearDeletedCache() {
  await toTab({ type: "deleted-clear" });
  try {
    await chrome.storage.session.remove("watDeletedCache");
  } catch (_) {
    /* storage.session may be unavailable */
  }
  await refreshDeletedStats();
  setNote($("#deleted-note"), t("popup_cache_cleared", "Cache cleared."), "ok");
}

async function clearMediaCache() {
  /* The content script revokes the object URLs it handed to the page before it
     clears the extension-origin store, so a reopened attachment cannot keep
     showing a stale blob. Fall back to the worker directly when no WhatsApp tab
     is available. */
  const res = await toTab({ type: "media-clear" });
  if (!res || !res.ok) {
    try {
      await chrome.runtime.sendMessage({ type: "wat-media-clear" });
    } catch (_) {
      /* worker may be unavailable */
    }
  }
  await refreshMediaStats();
  setNote($("#deleted-note"), t("popup_media_cache_cleared", "Media cache cleared."), "ok");
}
