/**
 * Feature: OLED dark mode.
 *
 * Two jobs, in this order, and the order matters:
 *
 *   1. FORCE WhatsApp's own dark theme on.
 *      WhatsApp Web does not style itself dark unconditionally. Its dark palette is
 *      gated behind a theme flag: the `dark` class on <html>/<body> and, crucially,
 *      on every `.color-refresh` wrapper, plus a `data-theme` attribute in newer
 *      builds. Override the design tokens on their own and nothing happens, because
 *      the dark branch of the stylesheet is never active.
 *
 *   2. THEN override the design tokens to true black.
 *      Only once WhatsApp is genuinely in dark mode do the ~200 custom properties
 *      in oled-dark.css have anything to act on.
 *
 * The styling itself lives in oled-dark.css (statically injected by the manifest,
 * because content-script CSS cannot be toggled at runtime). This file only manages
 * the root classes that gate those rules, so switching the theme is instant and
 * needs no reload.
 */
(function (NS) {
  "use strict";

  const util = NS.util;

  /**
   * Elements that carry the theme state. WhatsApp marks its themed wrappers with
   * `color-refresh`, and applies the theme class to each of them, not just to the
   * document.
   */
  const THEME_ROOTS = "html, body, .color-refresh";

  /** Class/attribute combinations that mean "light". */
  const LIGHT_CLASSES = ["light", "light-theme", "theme-light"];

  /* Everything we change while forcing the dark theme is recorded so that
     turning the force off restores WhatsApp's own state instead of leaving the
     page stuck in a half-applied theme. */
  const themedRoots = new Map();
  const themedAttrs = new Map();
  let metaState = null;

  function rememberRoot(el) {
    if (themedRoots.has(el)) return;
    themedRoots.set(el, {
      dark: el.classList.contains("dark"),
      light: LIGHT_CLASSES.filter((c) => el.classList.contains(c)),
    });
  }

  function forceThemeOn() {
    for (const el of themeRoots()) {
      if (!el || !el.classList) continue;
      rememberRoot(el);
      el.classList.add("dark");
      for (const c of LIGHT_CLASSES) el.classList.remove(c);
    }

    for (const el of [document.documentElement, document.body]) {
      if (!el) continue;
      if (!themedAttrs.has(el)) {
        themedAttrs.set(el, {
          theme: el.getAttribute("data-theme"),
          scheme: el.getAttribute("data-color-scheme"),
        });
      }
      el.setAttribute("data-theme", "dark");
      el.setAttribute("data-color-scheme", "dark");
    }

    // Newer builds also read prefers-color-scheme off the meta tag.
    let meta = null;
    try {
      meta = document.querySelector('meta[name="color-scheme"]');
    } catch (_) {
      meta = null;
    }

    if (!metaState) {
      metaState = {
        existed: !!meta,
        content: meta ? meta.getAttribute("content") : null,
      };
    }

    if (!meta) {
      meta = util.el("meta", { name: "color-scheme", content: "dark" });
      (document.head || document.documentElement).appendChild(meta);
      meta.setAttribute("data-wat-owned", "");
    } else {
      meta.setAttribute("content", "dark");
    }
  }

  function forceThemeOff() {
    for (const [el, state] of themedRoots) {
      if (!el.classList) continue;
      if (!state.dark) el.classList.remove("dark");
      for (const c of state.light) el.classList.add(c);
    }
    themedRoots.clear();

    for (const [el, state] of themedAttrs) {
      if (state.theme === null) el.removeAttribute("data-theme");
      else el.setAttribute("data-theme", state.theme);
      if (state.scheme === null) el.removeAttribute("data-color-scheme");
      else el.setAttribute("data-color-scheme", state.scheme);
    }
    themedAttrs.clear();

    if (metaState) {
      let meta = null;
      try {
        meta = document.querySelector('meta[name="color-scheme"]');
      } catch (_) {
        meta = null;
      }
      if (meta) {
        if (metaState.existed) {
          // Only undo our own edit; leave a value WhatsApp changed meanwhile.
          if (meta.getAttribute("content") === "dark") {
            if (metaState.content === null) meta.removeAttribute("content");
            else meta.setAttribute("content", metaState.content);
          }
        } else if (meta.hasAttribute && meta.hasAttribute("data-wat-owned")) {
          meta.remove();
        }
      }
      metaState = null;
    }
  }

  /* ---- custom palette ------------------------------------------------------
     When dark.palette === "custom" the chosen six colours are written as CSS
     custom properties on <html>; oled-dark.css maps WhatsApp's legacy and WDS
     tokens onto them (deriving hover/border shades with color-mix). Also
     computes the RGB triplets WhatsApp uses in rgba(var(--...-RGB), a) and a
     readable text colour for content placed on the accent. */

  const CUSTOM_VARS = [
    "--wat-p-bg",
    "--wat-p-surface",
    "--wat-p-text",
    "--wat-p-accent",
    "--wat-p-bubble-out",
    "--wat-p-bubble-in",
    "--wat-p-on-accent",
    "--wat-p-bg-rgb",
    "--wat-p-surface-rgb",
    "--wat-p-text-rgb",
    "--wat-p-accent-rgb",
    "--wat-p-bubble-out-rgb",
    "--wat-p-bubble-in-rgb",
  ];

  /* Fallback palette if WAT_SHARED is unavailable (defensive only). */
  const CUSTOM_FALLBACK = {
    bg: "#000000",
    surface: "#0d0d0d",
    text: "#e4e4e4",
    accent: "#25d366",
    bubbleOut: "#0a4d40",
    bubbleIn: "#0d0d0d",
  };

  function hexRgb(hex) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ""));
    if (!m) return [0, 0, 0];
    return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
  }

  function rgbTriplet(hex) {
    return hexRgb(hex).join(", ");
  }

  /** Black or white, whichever contrasts more with `hex`. */
  function contrastText(hex) {
    const [r, g, b] = hexRgb(hex).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum > 0.45 ? "#000000" : "#ffffff";
  }

  function applyCustomPalette(root, dark) {
    if (!root || !root.style || typeof root.style.setProperty !== "function") return;
    const custom =
      window.WAT_SHARED && typeof window.WAT_SHARED.sanitizePaletteCustom === "function"
        ? window.WAT_SHARED.sanitizePaletteCustom(dark.custom)
        : CUSTOM_FALLBACK;
    const values = {
      "--wat-p-bg": custom.bg,
      "--wat-p-surface": custom.surface,
      "--wat-p-text": custom.text,
      "--wat-p-accent": custom.accent,
      "--wat-p-bubble-out": custom.bubbleOut,
      "--wat-p-bubble-in": custom.bubbleIn,
      "--wat-p-on-accent": contrastText(custom.accent),
      "--wat-p-bg-rgb": rgbTriplet(custom.bg),
      "--wat-p-surface-rgb": rgbTriplet(custom.surface),
      "--wat-p-text-rgb": rgbTriplet(custom.text),
      "--wat-p-accent-rgb": rgbTriplet(custom.accent),
      "--wat-p-bubble-out-rgb": rgbTriplet(custom.bubbleOut),
      "--wat-p-bubble-in-rgb": rgbTriplet(custom.bubbleIn),
    };
    for (const [name, value] of Object.entries(values)) {
      root.style.setProperty(name, value);
    }
  }

  function clearCustomPalette(root) {
    if (!root || !root.style || typeof root.style.removeProperty !== "function") return;
    for (const name of CUSTOM_VARS) root.style.removeProperty(name);
  }

  function themeRoots() {
    // documentElement/body plus any .color-refresh wrapper, including ones React
    // created since the last pass.
    const out = [];
    if (document.documentElement) out.push(document.documentElement);
    if (document.body) out.push(document.body);
    let refresh;
    try {
      refresh = document.querySelectorAll(".color-refresh");
    } catch (_) {
      refresh = [];
    }
    for (const el of refresh) out.push(el);
    return out;
  }

  function applyTo(root, settings) {
    const dark = settings.dark;

    /* Stamped on every pass, unconditionally, so that "which build is actually
       running in this tab?" is answerable with one line of DevTools and without
       going through the extension at all. A tab keeps executing its original
       content script after the extension is reloaded, which is otherwise
       indistinguishable from a broken build. */
    root.setAttribute("data-wat-build", NS.BUILD || "?");

    util.setClass(root, NS.ROOT_CLASS, dark.enabled);

    const isCustom = dark.enabled && dark.palette === "custom";
    if (dark.enabled) {
      util.setClass(root, "wat-soft-dark", dark.palette === "soft");
      util.setClass(root, "wat-custom-palette", isCustom);
      // A custom palette owns the bubble colours, so the "pure black bubbles"
      // class must not flatten them to black when the user picked red/etc.
      util.setClass(root, "wat-black-bubbles", !!dark.blackBubbles && !isCustom);
      util.setClass(root, "wat-no-wallpaper", !!dark.removeWallpaper);
      util.setClass(root, "wat-round-avatars", !!dark.roundAvatars);
    } else {
      for (const c of [
        "wat-soft-dark",
        "wat-custom-palette",
        "wat-black-bubbles",
        "wat-no-wallpaper",
        "wat-round-avatars",
      ]) {
        root.classList.remove(c);
      }
    }
    if (isCustom) applyCustomPalette(root, dark);
    else clearCustomPalette(root);

    // Step 1: the theme flag. Done on every pass because React keeps adding new
    // .color-refresh wrappers. When forcing is switched off we actively undo the
    // classes/attributes we set, otherwise the toggle would leave WhatsApp stuck dark.
    if (dark.enabled && dark.forceDarkTheme) forceThemeOn();
    else forceThemeOff();

    NS.log("dark mode apply", {
      enabled: dark.enabled,
      force: dark.forceDarkTheme,
      htmlClass: root.className,
      refreshRoots: document.querySelectorAll(".color-refresh").length,
    });
  }

  NS.features.register("oled-dark", {
    name: NS.i18n.t("feature_oled_name", "OLED dark mode"),
    description: NS.i18n.t("feature_oled_desc", "True-black surfaces across WhatsApp Web."),
    enabledBy: () => true, // apply() handles both on and off states

    apply(settings) {
      applyTo(document.documentElement, settings);
    },
  });

  /* ------------------------------------------------------------------ probe */

  /**
   * Explains, step by step, whether the dark theme is actually active.
   *
   * The failure modes look identical from the outside ("nothing changed"), so this
   * reports each precondition separately: is our class on <html>, is WhatsApp's own
   * theme flag set, do the tokens resolve, and what colours actually got painted.
   */
  const PROBE_VARS = [
    "--panel-background",
    "--background-default",
    "--panel-header-background",
    "--conversation-panel-background",
    "--incoming-background",
    "--outgoing-background",
    "--primary",
    "--secondary",
    "--border-list",
    "--compose-input-background",
    // WhatsApp resolves the legacy names above through these.
    "--WDS-systems-bubble-surface-incoming",
    "--WDS-systems-bubble-surface-outgoing",
    "--WDS-surface-default",
    "--WDS-surface-emphasized",
    "--WDS-components-surface-nav-bar",
    "--WDS-systems-chat-surface-composer",
    "--WDS-background-wash-plain",
    "--WDS-lines-divider",
  ];

  function probeDark() {
    const html = document.documentElement;
    const body = document.body;

    const ourClasses = [];
    for (const c of [
      NS.ROOT_CLASS,
      "wat-soft-dark",
      "wat-custom-palette",
      "wat-black-bubbles",
      "wat-no-wallpaper",
      "wat-round-avatars",
    ]) {
      if (html.classList.contains(c)) ourClasses.push(c);
    }

    const refresh = Array.from(document.querySelectorAll(".color-refresh"));
    const refreshDark = refresh.filter((el) => el.classList.contains("dark"));

    // A diagnostic probe must never be the thing that breaks diagnostics: every DOM
    // API below is feature-detected so an unusual host (or the test harness) yields
    // "(unavailable)" instead of throwing and taking the whole report down with it.
    const computed = typeof getComputedStyle === "function" ? getComputedStyle : null;

    const vars = {};
    for (const v of PROBE_VARS) {
      let value = "";
      try {
        if (computed) value = String(computed(html).getPropertyValue(v) || "").trim();
      } catch (_) {
        value = "";
      }
      vars[v] = value || "(undefined)";
    }

    const painted = {};
    for (const sel of ["body", "#app", "#side", "#pane-side", "#main", "header"]) {
      let label = "(element not found)";
      try {
        const el = document.querySelector(sel);
        if (el && computed) label = computed(el).backgroundColor;
        else if (el) label = "(unavailable)";
      } catch (_) {
        label = "(unavailable)";
      }
      painted[sel] = label;
    }

    // Did our stylesheet actually get inserted, and is it after WhatsApp's?
    let ourSheetIndex = -1;
    let totalSheets = 0;
    for (const sheet of Array.from(document.styleSheets || [])) {
      totalSheets += 1;
      const href = sheet.href || "";
      if (href.includes("oled-dark.css") || href.includes("wa-web-tweaks")) {
        ourSheetIndex = totalSheets - 1;
      }
    }

    const themeActive = html.classList.contains("dark") || !!(body && body.classList.contains("dark"));

    let prefersDark = null;
    try {
      if (window.matchMedia) {
        prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      }
    } catch (_) {
      prefersDark = null;
    }

    let metaContent = null;
    try {
      const meta = document.querySelector('meta[name="color-scheme"]');
      metaContent = meta ? meta.getAttribute("content") : null;
    } catch (_) {
      metaContent = null;
    }

    return {
      ourClasses,
      ourSheetIndex,
      totalSheets,
      sheetIsLast: ourSheetIndex >= 0 && ourSheetIndex >= totalSheets - 1,
      htmlClass: html.className,
      bodyClass: body ? body.className : "",
      htmlDataTheme: html.getAttribute("data-theme"),
      bodyDataTheme: body ? body.getAttribute("data-theme") : null,
      colorSchemeMeta: metaContent,
      prefersDark,
      themeActive,
      colorRefresh: { total: refresh.length, dark: refreshDark.length },
      vars,
      painted,
    };
  }

  NS.darkProbe = probeDark;

  /* ------------------------------------------------------------------ probes: green on outgoing hover */

  /** "ho ancora il verde" cannot be fixed by guessing selectors. These two probes
      find the actual culprit: scan() lists WhatsApp's own hover rules for
      `.message-out` that resolve to a green colour, live() records the real
      element(s) that paint green while the user hovers the arrow. Both are
      read-only and only produce output when called from the console. */

  const RGB_RE = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/;

  function isGreenish(bg) {
    const m = RGB_RE.exec(bg);
    if (!m) return false;
    return +m[2] > +m[1] + 12 && +m[2] > +m[3] + 12 && +m[2] > 60;
  }

  function resolveColor(value) {
    const probe = document.createElement("span");
    probe.style.setProperty("background-color", value);
    (document.body || document.documentElement).appendChild(probe);
    let out = "";
    try {
      out = getComputedStyle(probe).backgroundColor;
    } catch (_) {
      out = "";
    }
    probe.remove();
    return out;
  }

  function scanGreenRules() {
    const hits = [];
    const seen = new Set();
    let rulesSeen = 0;
    for (const sheet of Array.from(document.styleSheets || [])) {
      let rules;
      try {
        rules = sheet.cssRules || sheet.rules;
      } catch (_) {
        continue;
      }
      if (!rules) continue;
      const walk = (list) => {
        for (const rule of Array.from(list || [])) {
          if (!rule) continue;
          if (rule.cssRules && typeof rule.cssRules.length === "number") {
            walk(rule.cssRules);
            continue;
          }
          const sel = rule.selectorText;
          const css = rule.cssText || "";
          if (!sel || !/message-out/.test(sel) || !/:hover/.test(sel)) continue;
          rulesSeen += 1;
          const m = /background(?:-color|-image)?\s*:\s*([^;}]+)/i.exec(css);
          if (!m) continue;
          const value = m[1].trim();
          const resolved = resolveColor(value);
          if (isGreenish(resolved) && !seen.has(sel + "|" + value)) {
            seen.add(sel + "|" + value);
            hits.push({ selector: String(sel).slice(0, 220), declared: value.slice(0, 80), painted: resolved });
          }
        }
      };
      walk(rules);
    }
    return { rulesSeen, hits };
  }

  function liveHoverCapture(ms) {
    return new Promise((resolve) => {
      const hits = [];
      const seen = new Set();
      const onMove = (e) => {
        const el = e.target;
        if (!el || !el.closest) return;
        let row = null;
        try {
          row = el.closest(".message-out, .message-in");
        } catch (_) {
          row = null;
        }
        if (!row) return;
        const snap = { el: el.tagName.toLowerCase(), cls: String(el.className || "").slice(0, 120) };
        const chain = [];
        let node = el;
        while (node && node !== row) {
          if (node.nodeType === 1 && node.classList) {
            chain.push(node.tagName.toLowerCase() + "." + Array.from(node.classList).slice(0, 4).join("."));
          }
          node = node.parentNode;
        }
        snap.chain = Array.from(row.classList).slice(0, 4).join(".") + " > " + chain.reverse().join(" > ");
        try {
          snap.bg = getComputedStyle(el).backgroundColor;
          snap.img = getComputedStyle(el).backgroundImage;
        } catch (_) {
          snap.bg = snap.img = "";
        }
        const key = snap.chain + "|" + snap.bg;
        const greenBg = isGreenish(snap.bg);
        const greenImg = /gradient/.test(snap.img) && isGreenish(snap.img);
        if ((greenBg || greenImg) && !seen.has(key)) {
          seen.add(key);
          hits.push(snap);
        }
      };
      document.addEventListener("mouseover", onMove, true);
      console.log(
        "%c[WA Web Tweaks] " +
          NS.i18n.t(
            "content_hover_probe_active",
            "hover probe active for $1s — hover the green area of your arrow",
            [ms / 1000]
          ),
        "color:#25d366"
      );
      const key = `wat-hover-probe-${Date.now()}`;
      const toast = document.createElement("div");
      toast.style.cssText = "position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:99999;background:#0f0f0f;color:#fff;padding:6px 14px;border-radius:6px;font:12px/1.4 system-ui;box-shadow:0 4px 16px rgba(0,0,0,.5)";
      toast.textContent = NS.i18n.t(
        "content_hover_probe_toast",
        "Hover probe: hover the green area"
      );
      toast.setAttribute("id", key);
      (document.body || document.documentElement).appendChild(toast);
      setTimeout(() => {
        document.removeEventListener("mouseover", onMove, true);
        const t = document.getElementById(key);
        if (t && t.remove) t.remove();
        resolve(hits);
      }, ms || 10000);
    });
  }

  NS.darkHoverProbe = {
    scan() {
      const r = scanGreenRules();
      console.groupCollapsed("[WA Web Tweaks] regole hover verdi in .message-out (" + r.hits.length + "/" + r.rulesSeen + ")");
      for (const h of r.hits) console.log(h.selector, "\ndeclared:", h.declared, "→ painted:", h.painted);
      console.groupEnd();
      return r;
    },

    async run() {
      const scan = this.scan();
      const live = await liveHoverCapture(10000);
      console.groupCollapsed("[WA Web Tweaks] catture live verdi su messaggi uscenti (" + live.length + ")");
      for (const h of live) console.log(h.chain, "| bg:", h.bg || "(none)", "| img:", (h.img && h.img !== "none") ? h.img.slice(0, 100) : "(none)");
      console.groupEnd();
      return { scan, live };
    },

    /* A broken widget (thick video seek bar, green bubble grey) is hard to fix
       blind. hunt() reports, for any element or candidates, what is painted and
       which stylesheet rules actually win — the culprit's selector falls out of
       it without asking the user to hover anything. */
    rulesFor(el) {
      if (!el || !el.matches) return [];
      const out = [];
      for (const sheet of Array.from(document.styleSheets || [])) {
        let rules;
        try {
          rules = sheet.cssRules || sheet.rules;
        } catch (_) {
          continue;
        }
        if (!rules) continue;
        const walk = (list) => {
          for (const rule of Array.from(list || [])) {
            if (!rule) continue;
            if (rule.cssRules && typeof rule.cssRules.length === "number") {
              walk(rule.cssRules);
              continue;
            }
            try {
              if (rule.selectorText && el.matches(rule.selectorText)) out.push(String(rule.cssText || ""));
            } catch (_) {
              /* invalid selector, ignore */
            }
          }
        };
        walk(rules);
      }
      return out;
    },

    snapshot(el) {
      if (!el || !el.getAttribute) return null;
      const cs = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const rules = this.rulesFor(el).filter((r) => /background|border-radius/.test(r));
      return {
        el: el.tagName.toLowerCase() + "." + Array.from(el.classList).slice(0, 8).join("."),
        size: `${Math.round(rect.width)}x${Math.round(rect.height)}`,
        visible: rect.height > 0 && rect.width > 0,
        bg: cs.backgroundColor,
        img: cs.backgroundImage,
        radius: cs.borderRadius,
        boxShadow: cs.boxShadow,
        rules: rules.slice(-6),
      };
    },

    hunt(desc) {
      const selector =
        desc ||
        [
          '[class*="seek"]',
          '[class*="Scrubber"]',
          '[class*="scrubber"]',
          '[class*="progress"]',
          '[class*="Progress"]',
          '[role="slider"]',
          '.video-player [role="button"]',
        ].join(",");
      let els;
      try {
        els = Array.from(document.querySelectorAll(selector)).slice(0, 20);
      } catch (_) {
        els = [];
      }
      const out = els.map((el) => this.snapshot(el)).filter(Boolean);
      console.groupCollapsed("[WA Web Tweaks] hunt " + (desc || "(seek/video candidates)") + " → " + out.length);
      for (const s of out) {
        console.log(s.el, `(${s.size}, visible:${s.visible})`, "\nbg:", s.bg, "| img:", (s.img && s.img !== "none") ? s.img.slice(0, 90) : "(none)", "| radius:", s.radius);
        for (const r of s.rules) console.log("   ", r.slice(0, 220));
      }
      console.groupEnd();
      return out;
    },

    /* Convenience: the user opens a video, then runs this. */
    video() {
      return this.hunt();
    },

    /* "Nella chat vedo solo 1 foto, le altre sono nere finché non le apro."
       Fixing that blind has been a disaster twice already, so this probe reports,
       for every multi-image message row on screen, each of its images: how its
       `src` loads (data:/blob:/https:), whether it ever decoded, its computed
       background, and which stylesheet rules can touch it. The black cell's
       selector falls out of it. Call while the offending chat is open. */
    gallery() {
      const rows = [];
      try {
        for (const row of Array.from(document.querySelectorAll('#main [data-id]')).slice(0, 60)) {
          if (row.querySelectorAll('img, [style*="background-image"]').length >= 2) {
            rows.push(row);
          }
        }
      } catch (_) {
        /* DOM not ready */
      }

      const out = rows.map((row) => {
        const cells = [];
        for (const img of Array.from(row.querySelectorAll("img"))) {
          const src = img.getAttribute("src") || "";
          const cs = getComputedStyle(img);
          cells.push({
            kind: "img",
            src: (src.startsWith("data:") ? "data:" : src.startsWith("blob:") ? "blob:" : src.slice(0, 60)) + (src.length > 60 ? "…" : ""),
            complete: img.complete,
            w: img.naturalWidth,
            decoded: img.naturalWidth > 0,
            bg: cs.backgroundColor,
            opacity: cs.opacity,
            rules: this.rulesFor(img).filter((r) => /background|opacity|filter/.test(r)).slice(-4),
          });
        }
        for (const cell of Array.from(row.querySelectorAll('[style*="background-image"]'))) {
          const cs = getComputedStyle(cell);
          const bi = cs.backgroundImage || "none";
          cells.push({
            kind: "bg",
            src: bi === "none" || bi === "initial" ? "none" : bi.slice(0, 60) + (bi.length > 60 ? "…" : ""),
            bg: cs.backgroundColor,
            size: `${Math.round(cell.getBoundingClientRect().width)}x${Math.round(cell.getBoundingClientRect().height)}`,
            rules: this.rulesFor(cell).filter((r) => /background|opacity|filter/.test(r)).slice(-4),
          });
        }
        return { row: row.getAttribute("data-id") || "(no id)", cells };
      });

      console.groupCollapsed("[WA Web Tweaks] righe multi-foto → " + out.length);
      for (const r of out) {
        console.log("row", r.row);
        for (const c of r.cells) {
          console.log(
            c.kind,
            c.src,
            c.kind === "img"
              ? `complete:${c.complete} w:${c.w} decoded:${c.decoded} bg:${c.bg} opacity:${c.opacity}`
              : `bg:${c.bg} size:${c.size}`,
            c.rules.length ? c.rules.map((x) => x.slice(0, 160)) : "(no matching rules)"
          );
        }
      }
      console.groupEnd();
      return out;
    },
  };
})(window.WAT);