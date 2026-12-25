/**
 * Diagnostics panel.
 *
 * This exists because WhatsApp Web has no stable extension API: when a feature
 * silently stops working, the cause is almost always a DOM change. These checks
 * tell you exactly which selector broke, instead of leaving you guessing.
 *
 * Nothing here writes to the DOM — it only reads. Open it from the popup.
 */
(function (NS) {
  "use strict";

  const tr = (key, fallback, substitutions) => NS.i18n.t(key, fallback, substitutions);

  /** Probe every entry in NS.S and report whether it currently matches. */
  function auditSelectors() {
    const out = [];
    for (const [name, candidates] of Object.entries(NS.S)) {
      if (!Array.isArray(candidates)) continue;
      let hit = null;
      let matchedCandidate = null;
      let count = 0;
      for (const sel of candidates) {
        let nodes;
        try {
          nodes = document.querySelectorAll(sel);
        } catch (_) {
          out.push({ name, sel, status: "invalid", count: 0 });
          continue;
        }
        if (nodes.length) {
          hit = sel;
          matchedCandidate = sel;
          count = nodes.length;
          break;
        }
      }
      out.push({
        name,
        status: hit ? "ok" : "missing",
        sel: matchedCandidate,
        count,
        candidates: candidates.length,
      });
    }
    return out;
  }

  /** Try to read the web client's build version, for bug reports. */
  function waVersion() {
    const candidates = [
      () => window.Debug && window.Debug.VERSION,
      () => {
        const el = document.querySelector("[data-version]");
        return el ? el.getAttribute("data-version") : null;
      },
      () => {
        const m = document.documentElement.innerHTML.match(/2\.\d{4}\.\d+/);
        return m ? m[0] : null;
      },
    ];
    for (const fn of candidates) {
      try {
        const v = fn();
        if (v) return String(v);
      } catch (_) {
        /* next */
      }
    }
    return null;
  }

  /**
   * Did our stylesheet actually take effect?
   *
   * Identifying it by `CSSStyleSheet.href` is unreliable: a stylesheet declared
   * in the manifest's content_scripts.css is injected by Chrome itself and is
   * often reported with an empty href, which makes the sheet "invisible" to this
   * probe even though its rules are live. So this asks the only question that
   * matters — does a token from our own sheet resolve on a throwaway element?
   *
   * Reads a custom property, never message text, and removes what it creates.
   */
  function probeOurCss() {
    const el = document.createElement("div");
    el.setAttribute("data-wat-css-probe", "");
    for (const c of [NS.ROOT_CLASS, "wat-black-bubbles", "wat-soft-dark"]) {
      el.classList.add(c);
    }
    document.documentElement.appendChild(el);

    let out;
    try {
      /* Resolved defensively: this runs inside a try/catch upstream, but it should
         be able to say "cannot measure" rather than simply fail. */
      const gs =
        (typeof window !== "undefined" && window.getComputedStyle) ||
        (typeof getComputedStyle === "function" ? getComputedStyle : null);
      if (!gs) {
        out = { panelBackground: "", incoming: "", wdsIncoming: "", available: false };
      } else {
        const cs = gs(el);
        out = {
          panelBackground: cs.getPropertyValue("--panel-background").trim(),
          incoming: cs.getPropertyValue("--incoming-background").trim(),
          wdsIncoming: cs.getPropertyValue("--WDS-systems-bubble-surface-incoming").trim(),
          available: true,
        };
      }
    } finally {
      el.remove();
    }

    /* Only meaningful when we could actually measure. */
    out.applied = out.available ? !!out.panelBackground || !!out.incoming : null;

    /* The WDS tokens are declared on WhatsApp's own app subtree, not on <html>,
       so read them where they actually live. An empty value here means the token
       name is stale for this build; a value means our override should be winning
       over it. */
    try {
      const app = NS.S && NS.S.appRoot ? NS.S.pick(NS.S.appRoot) : null;
      out.wdsHost = app ? "#app" : null;
      if (app) {
        const gs =
          (typeof window !== "undefined" && window.getComputedStyle) ||
          (typeof getComputedStyle === "function" ? getComputedStyle : null);
        if (gs) {
          const acs = gs(app);
          out.wdsIncoming = acs.getPropertyValue("--WDS-systems-bubble-surface-incoming").trim();
          out.wdsDefined = !!out.wdsIncoming;
        }
      }
    } catch (_) {
      out.wdsHost = null;
    }

    return out;
  }

  /**
   * Turns the dark probe into a human-readable diagnosis.
   *
   * "Nothing changed" is the same symptom for four unrelated causes, so the popup
   * needs to say which one it is instead of dumping a JSON blob.
   */
  function verdict(dark, css) {
    const problems = [];

    if (!dark.ourClasses.length) {
      problems.push(
        dark.totalSheets === 0
          ? tr(
              "diag_dark_missing_stylesheet",
              "The extension stylesheet is missing: check that 'css' is listed in manifest.json and reload the extension."
            )
          : tr(
              "diag_dark_no_classes",
              "No wat-* classes on <html>: the feature is not applying (extension not loaded, or Dark mode is off)."
            )
      );
    }

    /* Trust the functional probe over `sheet.href`: Chrome injects manifest CSS
       itself and frequently reports it with an empty href, so the href test
       reports "not injected" for a stylesheet that is demonstrably working. */
    const cssApplied = css ? css.applied : null;
    if (cssApplied === false) {
      problems.push(
        tr(
          "diag_dark_css_ineffective",
          "Our CSS is not taking effect: none of the tokens declared in oled-dark.css resolve on a probe element. The stylesheet is missing or a rule above it is winning."
        )
      );
    } else if (dark.ourSheetIndex < 0 && cssApplied !== true) {
      problems.push(
        tr(
          "diag_dark_css_not_injected",
          "oled-dark.css does not appear to be injected into the page, and no token from it resolves."
        )
      );
    } else if (!dark.sheetIsLast && dark.ourSheetIndex >= 0) {
      problems.push(
        tr(
          "diag_dark_sheet_late",
          "A WhatsApp stylesheet loads after ours ($1/$2): the extension stylesheet must be loaded last.",
          [dark.ourSheetIndex + 1, dark.totalSheets]
        )
      );
    }

    if (dark.ourClasses.length && !dark.themeActive && !dark.colorRefresh.dark) {
      problems.push(
        tr(
          "diag_dark_theme_inactive",
          "WhatsApp's own dark theme is not active: no .dark on <html>/<body> or on the .color-refresh wrappers. The token overrides do nothing until this is forced."
        )
      );
    }

    const undefinedVars = Object.entries(dark.vars).filter(([, v]) => v === "(undefined)");
    if (undefinedVars.length === Object.keys(dark.vars).length) {
      problems.push(
        tr(
          "diag_dark_vars_unknown",
          "No WhatsApp CSS variable resolved: the token names have changed in this build."
        )
      );
    } else if (undefinedVars.length) {
      problems.push(
        tr(
          "diag_dark_vars_partial",
          "$1 variable(s) not recognised in this build: $2",
          [undefinedVars.length, undefinedVars.map(([k]) => k).join(", ")]
        )
      );
    }

    return {
      ok: problems.length === 0,
      problems,
      summary:
        problems.length === 0
          ? tr("diag_dark_ok", "Dark mode is active and looks correct.")
          : problems[0],
    };
  }

  /**
   * One line describing how far recovery got.
   *
   * Reads left to right as a chain: if "notices seen" is 0 the notice text is not
   * being recognised; if it is non-zero but "restored" stays at 0, look at what
   * refused — "historical" means those deletions predate anything we saw (there
   * was nothing to recover, which is correct), "live-refused" is the guard that
   * stopped us claiming a message that is still on screen.
   */
  /**
   * The recovery line.
   *
   * Ordered so it answers "where did it stop?" without interpretation:
   * identity (`key`/`slot`), then the result (`restored`), then the refusals, then
   * the reasons a notice had nothing to claim at all. The last group is what makes
   * a non-working recovery diagnosable — `slot-matched 0/87` alone does not say
   * whether the notice carried no token, whether no pairing was recorded, or
   * whether the pairing named a message that was never cached, and those need
   * three different fixes.
   */
  function recoveryLine(d) {
    const st = (d && d.stages) || {};
    const n = (v) => (v === undefined ? "?" : v);
    return (
      `deleted — cached ${n(d && d.cached)} · notices seen ${n(st.notices)}` +
      ` · key-matched ${n(st.key)}` +
      ` · slot-matched ${n(st.slot)}/${n(st.slotTries)}` +
      ` · restored ${n(st.restored)} · on-screen ${n(d && d.recovered)}` +
      ` · repaired ${n(st.repairs)} · row-lost ${n(st.detachedRows)}` +
      ` · unmatched ${n(d && d.unmatched)} · historical ${n(st.historical)}` +
      ` · live-refused ${n(st.liveRefused)} · wrong-chat ${n(st.wrongChatRefused)}` +
      ` · no-chat ${n(st.noChatRefused)}` +
      ` · sub-fail ${n(st.substitutionFailures)}` +
      ` · out-filtered ${n(st.outgoingFiltered)}` +
      /* Where a notice died: no token on the row, no pairing, or a pairing that
         named an uncached message. */
      ` · no-token ${n(st.noToken)} · no-pairing ${n(st.noHint)} · no-cache ${n(st.noCache)}` +
      ` · pairs-open ${n(st.pendingHints)}` +
      ` · notice-id ${n(st.noticeShape)}` +
      /* Distinct ids vs. notices: a gap means every notice row carries the same
         value, which is why pairings are addressed by position and not by id. */
      ` · ids ${n(st.noticeTokens)} distinct, ${n(st.sharedNoticeIds)} shared` +
/* Media is read while the row is still on screen, so a failure there is
          silent and permanent: the bytes are gone by the time anyone looks. */
       ` · media ok ${n(st.mediaCaptured)} · gave-up ${n(st.mediaGaveUp)} · waiting ${n(st.mediaPending)}` +
      mediaDiagLine(d.mediaDiag) +
       ` · direction known ${n(st.directionKnown)} · chat known ${n(st.chatKnown)}`
    );
  }

  /* Where media reads failed, if any did. `media ok 0` alone does not say whether
     nothing had a source, the CDN refused, or IndexedDB never opened — three fixes
     that have nothing in common. The row is barely printed when the counters are
     all zero: `present 0` then means the row-scan itself no longer recognises
     attachments (markup change), while a bare `cached-hit` means the bytes were
     already there, which is success, not failure. */
  function mediaDiagLine(md) {
    if (!md || (!md.sources && !md.noSource && !md.already && !md.present)) return "";
    const parts = [];
    parts.push(`present ${md.present ?? 0}/${md.presentTrue ?? 0}`);
    parts.push(`calls ${md.calls ?? 0}`);
    parts.push(`off ${md.mediaOff ?? 0}`);
    parts.push(`src ${md.sources ?? 0}`);
    parts.push(`none ${md.noSource ?? 0}`);
    parts.push(`data+${md.dataOk ?? 0}/${md.dataFail ?? 0}`);
    parts.push(`proxy+${md.proxyOk ?? 0}/${md.proxyFail ?? 0}`);
    parts.push(`blocked ${md.blocked ?? 0}`);
    parts.push(`cors ${md.cors ?? 0}`);
    parts.push(`fetch ${md.fetchFail ?? 0}`);
    if ((md.idbBroken ?? 0) || (md.putFail ?? 0)) {
      parts.push(`idb ${md.idbBroken ?? 0}/${md.putFail ?? 0}`);
    }
    parts.push(`cached-hit ${md.already ?? 0}`);
    return ` · media: ${parts.join(" ")}`;
  }

  /**
   * A short plain-text report, meant to be pasted into a bug report.
   *
   * Deliberately text-only and DOM-only: it reads computed styles and attribute
   * counts, never message text.
   */
  function summary() {
    let r;
    try {
      r = collect();
    } catch (err) {
      /* collect() is already field-isolated; this is the last line of defence so a
         report is always produced, however broken the page is. */
      return `collect() failed outright: ${(err && err.message) || String(err)}`;
    }

    try {
    const lines = [
      `build ${NS.BUILD || "?"} | extension ${r.version} | WhatsApp ${r.waVersion || "unknown"}`,
      `loggedIn ${r.loggedIn} | conversation ${r.hasConversation} | chat ${(r.chat && r.chat.label) || "none"}` +
        (r.chat && r.chat.source ? ` [${r.chat.source}]` : ""),
      `watcher ${r.watcherRunning} | rows ${r.counts.messageRows}` +
        ` | nested-rows ${r.counts.nestedRows}` +
        ` | chatRows ${r.counts.chatRows}` +
        ` | recovered-in-dom ${r.counts.recoveredInDom}`,
    ];
    if (r.headerProbe && r.headerProbe.length) {
      lines.push(`header — ${r.headerProbe.join(" ; ")}`);
    }
    if (r.deleted) lines.push(recoveryLine(r.deleted));
    if (r.lastSeen) {
      const ls = r.lastSeen;
      let line = `lastseen — remembered ${ls.remembered ?? "?"} · injected ${ls.injected ?? "?"}`;
      if (ls.paintedSeen !== undefined) {
        /* Distinguishes "WhatsApp never showed a status" (nothing to copy)
           from "the line exists but stays hidden" (the injection case), and
           surfaces a feature that is simply switched off or header-less. */
        line += ` · painted-seen ${ls.paintedSeen} · hidden-seen ${ls.hiddenSeen}`;
        if (ls.enabled !== undefined) {
          line += ` · enabled ${ls.enabled} · header ${ls.headerOk} · src ${ls.keySource || "?"}`;
        }
        if (ls.lastLabel) line += ` · chat ${ls.lastLabel}`;
      }
      lines.push(line);
    }
    if (r.dark) {
      lines.push(
        `dark — classes ${r.dark.ourClasses.join(",") || "(none)"} | theme ${r.dark.themeActive}` +
          ` | color-refresh ${r.dark.colorRefresh.dark}/${r.dark.colorRefresh.total}` +
          ` | sheets ${r.dark.ourSheetIndex + 1}/${r.dark.totalSheets}`
      );
if (r.ourCss) {
          lines.push(
            `dark — our css ${r.ourCss.applied ? "applied" : r.ourCss.applied === false ? "NOT APPLIED" : "unmeasurable"}` +
              ` | --panel-background ${r.ourCss.panelBackground || "(unresolved)"}` +
              ` | --incoming-background ${r.ourCss.incoming || "(unresolved)"}`
          );
          lines.push(
            `dark — WDS token on ${r.ourCss.wdsHost || "(no app root)"}: ` +
              `${r.ourCss.wdsIncoming ? r.ourCss.wdsIncoming : "(unresolved — token name may be stale)"}`
          );
        }
      const bad = r.dark.vars && Object.entries(r.dark.vars).filter(([, v]) => v === "(undefined)");
      if (bad && bad.length) lines.push(`dark — unrecognised tokens: ${bad.map(([k]) => k).join(" ")}`);
      if (r.darkVerdict && !r.darkVerdict.ok) lines.push(`dark problem: ${r.darkVerdict.summary}`);
    }
    const missing = r.selectors.filter((s) => s.status === "missing").map((s) => s.name);
    lines.push(`selectors ${r.selectors.length - missing.length}/${r.selectors.length} ok`);
    if (missing.length) lines.push(`missing: ${missing.join(", ")}`);
    if (r.probeFailures && r.probeFailures.length) {
      lines.push(`probe failures: ${r.probeFailures.join(" | ")}`);
    }
    return lines.join("\n");
    } catch (err) {
      return `summary() failed while formatting: ${(err && err.message) || String(err)}`;
    }
  }

  /* Probe failures collected during one collect() pass. */
  const probeFailures = [];

  /**
   * Run one probe, keeping the report alive if it throws.
   *
   * Diagnostics are the tool you reach for when everything else is broken, so a
   * single bad probe must never be able to take the whole report down — that is
   * how a report turns into an unhelpful stack trace in an error dialog. Each
   * field is isolated and any failure is recorded by name in `probeFailures`.
   */
  function safe(fallback, label, fn) {
    try {
      const v = fn();
      return v === undefined ? fallback : v;
    } catch (err) {
      probeFailures.push(`${label}: ${(err && err.message) || String(err)}`);
      return fallback;
    }
  }

  function collect() {
    probeFailures.length = 0;

    const dark = safe(null, "darkProbe", () => (NS.darkProbe ? NS.darkProbe() : null));
    const css = safe(null, "ourCss", probeOurCss);
    const headerProbe = safe(null, "headerProbe", () => {
      const h = NS.S.pick(NS.S.conversationHeader);
      if (!h) return null;
      const out = [];
      for (const sel of NS.S.contactName) {
        let nodes;
        try {
          nodes = h.querySelectorAll(sel);
        } catch (_) {
          out.push(`${sel} → selector-error`);
          continue;
        }
        const hits = Array.from(nodes).slice(0, 3).map((n) => {
          const t = (n.getAttribute("title") || n.textContent || "").replace(/\s+/g, " ").trim();
          return `${n.tagName.toLowerCase()}${n.className ? "." + String(n.className).split(" ").filter(Boolean).join(".") : ""}:${t.slice(0, 40) || "(empty)"}`;
        });
        out.push(`${sel} → ${hits.length ? hits.join(" | ") : "(no match)"}`);
      }
      return out;
    });

    const report = {
      version: NS.VERSION,
      build: safe(null, "build", () => NS.BUILD),
      waVersion: safe(null, "waVersion", waVersion),
      url: safe(null, "url", () => location.href),
      loggedIn: safe(null, "loginScreen", () => !NS.S.pick(NS.S.loginScreen)),
      hasConversation: safe(false, "hasOpenConversation", () => NS.chat.hasOpenConversation()),
      chat: safe(null, "chat", () => NS.chat.identify()),
      headerProbe,
      watcherRunning: safe(false, "watcher", () => NS.watcher.isRunning()),
      dark,
      ourCss: css,
      darkVerdict: safe(null, "darkVerdict", () => (dark ? verdict(dark, css) : null)),
      counts: {
        messageRows: safe(0, "messageRows", () =>
          NS.S.messageRows ? NS.S.messageRows().length : NS.S.pickAll(NS.S.messageRow).length
        ),
        /* Nested matches under `#main [data-id]`: anything above 0 means the
           raw row list contains message *twins*, which corrupts neighbour and
           position matching if not deduplicated. */
        nestedRows: safe(0, "nestedRows", () => {
          const all = NS.S.pickAll(NS.S.messageRow);
          const top = NS.S.messageRows ? NS.S.messageRows().length : all.length;
          return all.length - top;
        }),
        chatRows: safe(0, "chatRows", () => NS.S.pickAll(NS.S.chatRow).length),
        recoveredInDom: safe(0, "recoveredInDom", () =>
          document.querySelectorAll("[data-wat-recovered]").length
        ),
      },
      /* Guarded on purpose: after the extension is reloaded, an already-open
         WhatsApp tab keeps running the previous content script, so methods added
         by a newer build may simply not exist. */
      deleted: safe(null, "deleted", () =>
        NS.deleted
          ? {
              cached: NS.deleted.cachedCount(),
              recovered: NS.deleted.recoveredCount(),
              unmatched: NS.deleted.unmatchedCount(),
              stages: typeof NS.deleted.stats === "function" ? NS.deleted.stats() : null,
              mediaDiag:
                NS.media && typeof NS.media.diag === "function" ? NS.media.diag() : null,
            }
          : null
      ),
      lastSeen: safe(null, "lastSeen", () => (NS.lastSeen ? NS.lastSeen.stats() : null)),
      selectors: safe([], "selectors", auditSelectors),
    };

    report.probeFailures = probeFailures.slice();
    return report;
  }

  NS.diagnostics = { collect, auditSelectors, waVersion, probeOurCss, summary, recoveryLine };

  /** Mirror the audit to the console so it survives a closed popup. */
  function print() {
    const report = collect();
    const dark = report.dark || {};

    /* Every field read defensively. print() is called from a message handler, so a
       throw here used to surface as a Chrome error dialog full of source code
       instead of the report that was asked for. */
    try {
      console.groupCollapsed("%c[WA Web Tweaks] diagnostics", "color:#25d366;font-weight:bold");
      console.log("build", report.build, "| extension", report.version);
      console.log("WhatsApp Web", report.waVersion || "unknown");
      console.log("chat", report.chat);

      if (report.dark) {
        const v = report.darkVerdict || { ok: false, problems: [] };
        const refresh = dark.colorRefresh || { dark: 0, total: 0 };
        console.log("dark — classes:", (dark.ourClasses || []).join(", ") || "(none)");
        console.log("dark — WhatsApp theme active:", dark.themeActive);
        if (report.ourCss) console.log("dark — our stylesheet applied:", report.ourCss);
        console.log("dark — .color-refresh:", `${refresh.dark}/${refresh.total} with .dark`);
        console.log(
          "dark — stylesheet position:", `${(dark.ourSheetIndex ?? -1) + 1}/${dark.totalSheets}`
        );
        if (dark.vars) {
          console.table(Object.entries(dark.vars).map(([token, value]) => ({ token, value })));
        }
        console.log("dark — painted surfaces:", dark.painted);
        if (v.ok) console.log("Dark mode: everything checks out.");
        else console.warn("Dark mode:", v.problems);
      }

      /* Recovery is a four-step chain; print every step so a failure names itself. */
      if (report.deleted) {
        const st = report.deleted.stages || {};
        console.log(recoveryLine(report.deleted));
        if (st.directionKnown !== undefined && st.cached && st.directionKnown < st.cached) {
          console.warn(
            `deleted — direction unknown on ${st.cached - st.directionKnown} entries: the bubble selector no longer matches.`
          );
        }
      }

      console.table(
        (report.selectors || []).map((s) => ({
          selector: s.name,
          status: s.status,
          matches: s.count,
        }))
      );
      if ((report.selectors || []).some((s) => s.status === "missing")) {
        console.warn(
          "Missing selectors usually mean WhatsApp changed its markup. Update core/selectors.js."
        );
      }
      if (report.probeFailures && report.probeFailures.length) {
        console.warn("Probes that threw:", report.probeFailures);
      }
    } catch (err) {
      /* Losing the pretty console view is acceptable; losing the report is not. */
      console.warn("[WA Web Tweaks] diagnostics display failed:", err);
    } finally {
      console.groupEnd();
    }
    return report;
  }

  NS.diagnostics.print = print;
})(window.WAT);