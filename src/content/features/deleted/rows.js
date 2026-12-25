/**
 * DOM row helpers for deleted-message recovery.
 *
 * Everything that turns a WhatsApp message row into an id, a direction or a
 * readable body lives here. Pure-ish DOM reading: no recovery state.
 */
(function (NS) {
  "use strict";

  const util = NS.util;
  const S = NS.S;
  const classify = NS.deletedText.classify;

  /**
   * A row's identity, read from `data-id`.
   *
   * This used to be filtered through `/^(true|false)_…$/`, on the reasonable-sounding
   * theory that only a real message row carries that shape. The filter is precisely
   * what stopped recovery from working at all: when WhatsApp replaces a deleted
   * message with the notice, the notice row's `data-id` is *not* always `true_…` /
   * `false_…`, and a row that yields no token is a hole in the sequence. The diff
   * then sees a remembered message leave and nothing arrive, there is nothing to
   * pair, and the notice is correctly-but-uselessly reported as historical — which
   * is what `slot-matched 0/87` looks like in the diagnostics.
   *
   * Being permissive is safe in the other direction, because `cache` is keyed by
   * the very same token: a pairing can only ever resolve to a row that was itself
   * cached while intact, in this chat, with a matching direction. Junk tokens cost
   * a cache entry, never a wrong restoration.
   */
  function rowToken(value) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }

  /** Token of a row element. */
  function rowId(row) {
    return row && row.getAttribute ? rowToken(row.getAttribute("data-id")) : null;
  }

  /**
   * How a token looks, for the diagnostics.
   *
   * The point of this is that a shape mismatch between the row we cache and the
   * row we later have to identify is invisible in every other counter: the pairing
   * simply reports zero attempts. Naming the shape is what makes that failure
   * readable from a bug report instead of a guessing game.
   */
  function tokenShape(token) {
    if (!token) return "none";
    if (token.startsWith("true_")) return "true_";
    if (token.startsWith("false_")) return "false_";
    const cut = token.indexOf("_");
    return cut > 0 ? "other:" + token.slice(0, cut) + "_" : "other";
  }

  function rowDirection(row) {
    /* Legacy class names (removed in current WhatsApp Web). */
    if (row.matches(".message-in")) return "incoming";
    if (row.matches(".message-out")) return "outgoing";
    if (row.querySelector(".message-in")) return "incoming";
    if (row.querySelector(".message-out")) return "outgoing";
    /* Modern WhatsApp: data-id "true_..." = your outgoing message. */
    const id = rowId(row) || "";
    if (id.startsWith("true_")) return "outgoing";
    /* data-pre-plain-text on the copyable block: "[4:50 PM, You]: ..." */
    const pre = row.querySelector("[data-pre-plain-text]");
    if (pre) {
      const pt = pre.getAttribute("data-pre-plain-text") || "";
      if (pt.includes("You]")) return "outgoing";
      if (pt.includes("]:")) return "incoming";
    }
    /* Message tails and status ticks. Icon names are stable across reskins;
       `msg-*` ticks only ever appear on outgoing messages, while the tail
       icons say which side the bubble hangs on directly. */
    if (row.querySelector('[data-icon="tail-in"]')) return "incoming";
    if (row.querySelector('[data-icon="tail-out"], [data-icon^="msg-"]')) {
      return "outgoing";
    }
    /* Geometric fallback: outgoing bubbles sit on the right half of #main.
       The row itself may be full-width, so prefer the narrowest visible
       child (the bubble) when the row spans nearly the whole pane. */
    try {
      const main = document.getElementById("main");
      const m = main && main.getBoundingClientRect();
      if (m && m.width > 0) {
        let target = row.getBoundingClientRect();
        if (target.width >= m.width * 0.9) {
          for (const child of row.querySelectorAll("div")) {
            const c = child.getBoundingClientRect();
            if (c.width > 40 && c.width < m.width * 0.7 && c.height > 10) {
              target = c;
              break;
            }
          }
          /* Still full-width: the copyable block sits inside the bubble
             wherever the bubble is, so measure it instead of the row. */
          if (target.width >= m.width * 0.9 && pre) target = pre.getBoundingClientRect();
        }
        if (target.width < m.width * 0.9 && target.width > 0) {
          const center = target.left + target.width / 2;
          const mainCenter = m.left + m.width / 2;
          if (center > mainCenter + m.width * 0.15) return "outgoing";
          if (center < mainCenter - m.width * 0.15) return "incoming";
        }
      }
    } catch (_) {}
    return "unknown";
  }

  function rowText(row) {
    const holder = S.pick(S.messageText, row);
    let raw = "";
    if (holder) {
      raw = holder.innerText || holder.textContent || "";
    }
    /* If the holder only contains a timestamp (e.g. "10:22 PM"), it's not
       the message text — ignore it and fall through to the full row. */
    const looksLikeTime = /^\s*\d{1,2}:\d{2}\s*(AM|PM)?\s*$/i.test(raw.trim());
    if (!raw.trim() || looksLikeTime) raw = row.innerText || row.textContent || "";
    /* WhatsApp often puts the "message deleted" label only in aria-label.
       Check: 1) row itself, 2) ancestors, 3) descendants. */
    if (!raw.trim()) {
      /* self */
      const al = row.getAttribute && row.getAttribute("aria-label");
      if (al && al.trim()) return al;
      /* ancestors */
      let cur = row.parentElement;
      while (cur && cur !== document.body) {
        const a = cur.getAttribute && cur.getAttribute("aria-label");
        if (a && a.trim()) return a;
        cur = cur.parentElement;
      }
      /* descendants */
      try {
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_ELEMENT);
        while ((cur = walker.nextNode())) {
          const a = cur.getAttribute && cur.getAttribute("aria-label");
          if (a && a.trim()) return a;
        }
      } catch (_) {}
    }
    return raw;
  }

  function rowKey(row, text, direction) {
    const id = rowId(row);
    if (id) return id;
    // Fallback: no usable data-id, build a key that survives a re-render.
    return util.hash(direction + "|" + util.normaliseLabel(text) + "|" + row.className);
  }

  /** Rows currently rendered, reduced to message ids (null where there is none). */
  function idsOf(rows) {
    return rows.map(rowId);
  }

  /**
   * Containers a deletion notice can sit in. Both are structural — no generated
   * class names, per the rule in selectors.js — and a notice carries no
   * `data-id` in at least one of the two shapes WhatsApp has shipped.
   */
  const NOTICE_ROW_SELECTORS = ['#main [role="row"]', '#main [role="listitem"]'];

  /** Document order, for merging rows found by two different tests. */
  function byDocumentOrder(a, b) {
    if (a === b) return 0;
    if (typeof a.compareDocumentPosition !== "function") return 0;
    const rel = a.compareDocumentPosition(b);
    if (rel & 4) return -1; /* b follows a */
    if (rel & 2) return 1; /* b precedes a */
    return 0;
  }

  /**
   * Every row the sequence diff should see — including a deletion notice that
   * has no `data-id` of its own.
   *
   * `S.messageRows` finds rows *by* their id, which is the right identity for a
   * message but is not guaranteed to exist: a notice can be rendered as a bare
   * row with no id at all. Such a row is invisible to the diff — it never enters
   * the id sequence, so the message that left its slot is never paired with it,
   * and a notice with no pairing is never recovered. Row-sequence has always
   * been able to match a null id through its neighbours; nothing was ever
   * feeding it one.
   *
   * Only elements that actually read as a deletion notice are added, and only
   * ones with no `data-id` anywhere beneath them. Date separators and other
   * id-less chrome are never notices, so they cannot enter the sequence here,
   * and a row that already has an id is left to `S.messageRows` alone.
   */
  function currentRows() {
    const rows = S.messageRows();
    const extra = [];
    for (const sel of NOTICE_ROW_SELECTORS) {
      let found;
      try {
        found = document.querySelectorAll(sel);
      } catch (_) {
        continue;
      }
      for (const el of found) {
        if (el.hasAttribute("data-id")) continue;
        if (el.querySelector("[data-id]")) continue;
        if (rows.indexOf(el) !== -1) continue;
        const text = el.textContent || "";
        if (text.length > 240) continue;
        if (!classify(text)) continue;
        let covered = false;
        for (const kept of rows) {
          if (kept.contains(el)) {
            covered = true;
            break;
          }
        }
        if (!covered) extra.push(el);
      }
      if (extra.length) break;
    }
    if (!extra.length) return rows;
    return rows.concat(extra).sort(byDocumentOrder);
  }

  /**
   * A row's identity: the ids of the rows on either side of it.
   *
   * Deliberately never the row's own `data-id`. That attribute identifies a
   * message, not a position, and WhatsApp gives every "message deleted"
   * placeholder the same value — so anything keyed by it treats unrelated notices
   * as one row. The pair of neighbours is what the diff already uses to say which
   * message left which position, and it is distinct for adjacent notices.
   */
  function slotOf(before, after) {
    return String(before) + "|" + String(after);
  }

  /** The same slot, for a row sitting at `at` in the current log. */
  function slotAt(rows, at) {
    if (!(at >= 0) || at >= rows.length) return null;
    return slotOf(at > 0 ? rowId(rows[at - 1]) : null, rowId(rows[at + 1]));
  }

  /**
   * Find the live row standing in for a notice whose element React has replaced.
   *
   * By slot first, because that is the identity. The `data-id` fallback applies
   * only when it is genuinely unique in the log: the deletion placeholder's id is
   * shared by every notice, and matching on it used to hand back whichever one
   * happened to be in the log — substituting one message's text into another
   * message's row.
   */
  function reattach(rows, slot, token) {
    for (let i = 0; i < rows.length; i++) {
      if (slotAt(rows, i) === slot) return rows[i];
    }
    if (!token) return null;
    const same = rows.filter((r) => rowId(r) === token);
    return same.length === 1 ? same[0] : null;
  }

  NS.deletedRows = {
    rowToken,
    rowId,
    tokenShape,
    rowDirection,
    rowText,
    rowKey,
    idsOf,
    NOTICE_ROW_SELECTORS,
    byDocumentOrder,
    currentRows,
    slotOf,
    slotAt,
    reattach,
  };
})(window.WAT);
