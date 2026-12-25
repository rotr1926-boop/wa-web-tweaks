/**
 * Keep the "last seen ..." line visible in the conversation header.
 *
 * WhatsApp paints the status under the contact name ("last seen today at
 * 2:33 PM") and then removes it after a while, leaving the header blank. This
 * feature remembers the last durable status WhatsApp itself showed for the
 * open chat and re-inserts it when WhatsApp drops the line.
 *
 * Scope and honesty rules:
 *   - Only values WhatsApp already displayed to us are ever shown. Nothing is
 *     fetched, guessed, or reconstructed — if WhatsApp never showed a status
 *     for this chat (privacy), we have nothing to re-display.
 *   - Live states ("online", "typing...") are not remembered; while WhatsApp
 *     shows one, our copy stays hidden so the real, current state wins.
 *   - The injected element is marked [data-wat-lastseen] so it is never
 *     mistaken for WhatsApp's own line, never picked up as the contact name,
 *     and is removed cleanly when the feature is disabled.
 */
(function (NS) {
  "use strict";

  /**
   * Status matching, accent- and language-aware.
   *
   * WhatsApp renders the presence line in the client language, so a single
   * English `^last seen` never matches "ultimo accesso ...". Both regexes are
   * tested against the normalised (lowercased, accents stripped) candidate.
   * Anchored on purpose: a contact *named* "Online Store" must not read as a
   * live status.
   */
  function statusNorm(t) {
    return String(t || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  /** Values worth remembering across WhatsApp's own removals. */
  const DURABLE_RE =
    /^(last seen|ultimo accesso|ultima vez|vu pour la derniere fois|zuletzt gesehen|visto por ultimo|laatst gezien|последний раз|ostatnio widziany|son gorulen|마지막으로|最後に)/;
  /** Anything WhatsApp currently shows as a presence status. */
  const LIVE_RE =
    /^(last seen|typing|is typing|recording|ultimo accesso|ultima vez|escribiendo|sta scrivendo|schreibt|aan het typen|в сети|yazıyor|마지막으로|最後に)(?:\s|$|[.…])|^(online|en ligne)(?:\s*[.…])?$/;

  function isDurable(t) {
    return DURABLE_RE.test(statusNorm(t));
  }

  function isLive(t) {
    return LIVE_RE.test(statusNorm(t));
  }

  /** chatKey -> last durable "last seen ..." text WhatsApp showed us. */
  const remembered = new Map();

  let injectedCount = 0;
  /** Apply passes where WhatsApp's own line was visible / present-but-hidden. */
  let paintedSeen = 0;
  let hiddenSeen = 0;
  /** Last apply-pass observations, surfaced in the diagnostics report so a
      silent failure (feature off / header missing / key source) names itself. */
  let lastEnabled = null;
  let lastHeader = null;
  let lastSource = "";
  let lastLabel = "";

  function header() {
    return NS.S.pick(NS.S.conversationHeader);
  }

  /**
   * Is this element actually painted?
   *
   * WhatsApp often keeps the status line in the DOM but hides it (display:none
   * or visibility:hidden) instead of removing it. A hidden element still has
   * the text, so without this check we would believe WhatsApp is showing a
   * status right now and never inject our own copy — which is exactly what
   * "sometimes the line is missing" looked like.
   */
  function isPainted(el) {
    try {
      /* display:none (on the element or an ancestor) yields no client rects.
         Opacity is deliberately NOT checked: WhatsApp fades the line in, so
         reading opacity mid-animation would report a visible status as hidden. */
      if (el.getClientRects().length === 0) return false;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") return false;
      return true;
    } catch (_) {
      return true;
    }
  }

  /**
   * WhatsApp's own status element in the header area, or null when absent.
   *
   * Three details matter here, each learned the hard way:
   *
   *   - the status often lives in `title`/`aria-label` rather than textContent
   *     (the contact-name probe reads the same attributes, which is how a
   *     status once leaked into the chat label);
   *   - it can sit one level outside `<header>` after a markup shuffle, so the
   *     search root is the header and its parent;
   *   - wrappers containing OUR injected copy must never count as WhatsApp's
   *     line, or every apply pass would remove and re-inject.
   *
   * With `paintedOnly`, elements present but not displayed are ignored —
   * WhatsApp keeps the text around after hiding the line, and "hidden text"
   * must never win against a live, painted status.
   */
  function findStatus(h, paintedOnly) {
    const roots = [h];
    if (h.parentElement) roots.push(h.parentElement);

    let best = null;
    let bestDepth = -1;
    const seenEls = new Set();

    for (const root of roots) {
      for (const el of root.querySelectorAll("*")) {
        if (seenEls.has(el)) continue;
        seenEls.add(el);
        if (el.hasAttribute && el.hasAttribute("data-wat-lastseen")) continue;
        if (el.querySelector && el.querySelector("[data-wat-lastseen]")) continue;

        let t = null;
        const raws = [el.textContent, el.getAttribute && el.getAttribute("title")];
        if (el.getAttribute) raws.push(el.getAttribute("aria-label"));
        for (const raw of raws) {
          const c = String(raw || "").replace(/\s+/g, " ").trim();
          if (c && c.length <= 64 && isLive(c)) {
            t = c;
            break;
          }
        }
        if (!t) continue;
        if (paintedOnly && !isPainted(el)) continue;

        let depth = 0;
        for (let p = el.parentElement; p && p !== root; p = p.parentElement) depth++;
        if (depth > bestDepth) {
          bestDepth = depth;
          best = { el, text: t };
        }
      }
    }
    return best;
  }

  /* WhatsApp paints an "online" line; the contact is not playing with their
     presence status the way they were a moment later, and the user wants that
     line green rather than the neutral grey. Matched by the same normalised
     text as the live/durable tests, so it works in any client language with no
     extra localisation. */
  const ONLINE_RE = /^(online|en ligne)(?:\s*[.…])?$/;

  function greenClassFor(t) {
    return ONLINE_RE.test(statusNorm(t));
  }

  /** Colour WhatsApp's own live "online" line green, and nothing else. */
  function markOnline(headerEl, liveEl) {
    const root = headerEl || document;
    let shifting = false;
    for (const el of Array.from(root.querySelectorAll(".wat-live-online"))) {
      const keep = liveEl && el === liveEl;
      if (!keep) {
        el.classList.remove("wat-live-online");
        shifting = true;
      }
    }
    if (liveEl && !liveEl.classList.contains("wat-live-online")) {
      liveEl.classList.add("wat-live-online");
      shifting = true;
    }
    return shifting;
  }

  function removeInjected(h) {
    const root = h || document;
    for (const node of Array.from(root.querySelectorAll("[data-wat-lastseen]"))) {
      node.remove();
      injectedCount = Math.max(0, injectedCount - 1);
    }
  }

  /**
   * Where to put our line so it lands *under* the contact name.
   *
   * Inserting directly after the name is not enough: WhatsApp wraps the name in
   * a horizontal flex row (name + mute icon + …), so a block element inserted
   * there becomes another item in that row and appears beside the name. Walk up
   * to the first ancestor that stacks its children vertically, and insert after
   * the whole row that contains the name.
   */
  function insertionPoint(h, anchor) {
    let node = anchor;
    let parent = node.parentElement;
    while (parent && parent !== h) {
      let cs = null;
      try {
        cs = getComputedStyle(parent);
      } catch (_) {
        cs = null;
      }
      const display = cs ? String(cs.display || "") : "";
      const direction = cs ? String(cs.flexDirection || "") : "";
      if (display.includes("flex") && direction.startsWith("column")) {
        return { host: parent, after: node, reverse: direction.includes("reverse") };
      }
      if (/block|grid|table/.test(display)) {
        return { host: parent, after: node, reverse: false };
      }
      node = parent;
      parent = parent.parentElement;
    }
    return { host: node.parentElement || h, after: node, reverse: false };
  }

  /** Insert (or refresh) our copy of the status under the contact name. */
  function inject(h, text) {
    let span = h.querySelector("[data-wat-lastseen]");
    if (!span) {
      span = document.createElement("span");
      span.setAttribute("data-wat-lastseen", "1");
      span.className = "wat-lastseen";
      /* Place it right after the contact name so it lands where WhatsApp's
         own status line used to sit. Never anchor on a status-like node. */
      let anchor = null;
      for (const sel of NS.S.contactName) {
        let node;
        try {
          node = h.querySelector(sel);
        } catch (_) {
          continue;
        }
        if (!node) continue;
        const t = (node.getAttribute("title") || node.textContent || "")
          .replace(/\s+/g, " ")
          .trim();
        if (t && t.length <= 64 && !isLive(t)) {
          anchor = node;
          break;
        }
      }
      if (anchor && anchor.parentElement) {
        const place = insertionPoint(h, anchor);
        if (place.after && place.after.parentElement === place.host) {
          if (place.reverse) place.host.insertBefore(span, place.after);
          else place.after.insertAdjacentElement("afterend", span);
        } else {
          place.host.appendChild(span);
        }
      } else {
        h.appendChild(span);
      }
      injectedCount += 1;
    }
    if (span.textContent !== text) span.textContent = text;
  }

  NS.features.register("last-seen", {
    name: NS.i18n.t("feature_last_seen_name", "Persistent last seen"),
    description: NS.i18n.t(
      "feature_last_seen_desc",
      "Re-displays the last-seen line WhatsApp showed and then hid. Local only."
    ),

    apply(settings) {
      const enabled = !!(settings.lastSeen && settings.lastSeen.enabled);
      lastEnabled = enabled;
      const h = header();
      lastHeader = !!h;
      if (!enabled || !h || !NS.chat.hasOpenConversation()) {
        removeInjected(h ? h : undefined);
        markOnline(h || undefined, null);
        return;
      }

      const chat = NS.chat.identify();
      lastSource = chat ? chat.source : "none";
      lastLabel = chat ? chat.label : "";
      /* Never bucket unidentified moments under a shared fallback key:
         that is how one chat's status ends up displayed in another. */
      if (!chat || !chat.key || chat.key === "__unknown__") {
        removeInjected(h);
        return;
      }
      const key = chat.key;

      /* A painted status is WhatsApp's live word: it wins, remember durable
         values so we can restore them later, and never compete with it. */
      const painted = findStatus(h, true);
      if (painted) {
        paintedSeen += 1;
        /* "online" is the one status the user wants visible in green rather than
           stashed away as remembered text — and it is a live word, never
           durable, so it can never displace a remembered last-seen. */
        markOnline(h, greenClassFor(painted.text) ? painted.el : null);
        if (isDurable(painted.text)) remembered.set(key, painted.text);
        removeInjected(h);
        return;
      }

      markOnline(h, null);

      /* No painted line, but WhatsApp may still keep the text in the DOM
         (hidden). It displayed that value before — remember it, then cover
         the gap it left with our own copy. */
      const hidden = findStatus(h, false);
      if (hidden) {
        hiddenSeen += 1;
        if (isDurable(hidden.text)) remembered.set(key, hidden.text);
      }

      const text = remembered.get(key);
      if (!text) {
        removeInjected(h);
        return;
      }
      inject(h, text);
    },

    teardown() {
      removeInjected();
    },

    stats() {
      return NS.lastSeen.stats();
    },
  });

  NS.lastSeen = {
    stats() {
      /* Counted live in the DOM rather than from a counter: React re-renders
         can drop our span without telling us, and a drifting counter would
         report "injected 1" with nothing on screen. */
      let live = 0;
      try {
        live = document.querySelectorAll("[data-wat-lastseen]").length;
      } catch (_) {
        /* document unavailable — fall back to the tracked count */
        live = injectedCount;
      }
      return {
        remembered: remembered.size,
        injected: live,
        paintedSeen,
        hiddenSeen,
        enabled: lastEnabled,
        headerOk: lastHeader,
        keySource: lastSource,
        lastLabel,
      };
    },
  };
})(window.WAT);
