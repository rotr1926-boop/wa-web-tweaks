/**
 * Rendering and repairing recovered blocks in WhatsApp's DOM.
 *
 * The recovered block is inserted into the row that now holds the deletion
 * notice, and put back when React re-renders that row. State maps are supplied
 * by the feature through the factory so this file has no globals of its own.
 */
(function (NS) {
  "use strict";

  const tr = (key, fallback, substitutions) => NS.i18n.t(key, fallback, substitutions);
  const util = NS.util;
  const classify = NS.deletedText.classify;

  /* Small circular-arrow icon shown in the recovered card's "deleted" pill. */
  const RECOVERED_ICON =
    '<svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true" focusable="false">' +
    '<path fill="currentColor" d="M12 5V2L7.5 6.5 12 11V7.5a4.5 4.5 0 1 1-4.5 4.5H5A7 7 0 1 0 12 5z"/>' +
    "</svg>";

  NS.deletedRender = {
    create({ cache, restoredNotices }) {
      /**
       * Find the text node holding the deletion notice inside this row.
       *
       * A real notice is always a short, self-contained phrase. Requiring that keeps
       * us from mistaking an ordinary message that happens to quote the phrase
       * ("non scrivere 'this message was deleted'") for a deletion.
       *
       * @returns {Element|null} the element that contains it (we hide that)
       */
      function findNoticeHost(row) {
        let node;
        const hits = [];

        /* 1. A text node that is exactly the notice. Preferred: it is the tightest
              possible match, so only the notice itself gets hidden. */
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        while ((node = walker.nextNode())) {
          const value = (node.nodeValue || "").trim();
          if (!value || value.length > 120) continue;
          if (classify(value)) hits.push(node.parentElement);
        }

        for (const el of hits) {
          if (el && el.children.length === 0) return el;
        }
        if (hits.length) return hits[0];

        /* 2. WhatsApp split the phrase across nodes, or nests extra spans around it,
              so no single text node reads as the notice on its own. Fall back to the
              row as a whole and then walk down to the tightest container that still
              reads as one. */
        if (classify(row.textContent || "")) return smallestNoticeContainer(row);

        /* 3. The phrase lives only in aria-label on the row, an ancestor, or a descendant.
              Use the same logic as rowText: check self, ancestors, then descendants. */
        try {
          /* self */
          const al = row.getAttribute("aria-label");
          if (al && classify(al)) return row;
          /* ancestors */
          let cur = row.parentElement;
          while (cur && cur !== document.body) {
            const a = cur.getAttribute("aria-label");
            if (a && classify(a)) return cur;
            cur = cur.parentElement;
          }
          /* descendants */
          const walker = document.createTreeWalker(row, NodeFilter.SHOW_ELEMENT);
          while ((node = walker.nextNode())) {
            const a = node.getAttribute("aria-label");
            if (a && classify(a)) return node;
          }
        } catch (_) {}

        return null;
      }

      /** Deepest element inside `el` whose text still classifies as a deletion notice. */
      function smallestNoticeContainer(el) {
        let best = el;
        const walk = (node) => {
          for (const child of Array.from(node.children)) {
            const label = child.getAttribute("aria-label") || child.textContent || "";
            if (classify(label)) {
              best = child;
              walk(child);
            }
          }
        };
        walk(el);
        return best;
      }

      /**
       * The state of our own copy, read from the DOM rather than from a marker
       * attribute.
       *
       * The attribute cannot be trusted: React rewrites the row's subtree whenever
       * it re-renders, and it takes our injected node and our attribute with it. If
       * "already restored" were answered by the attribute, the block would count as
       * present after React had already deleted it and would never be rebuilt.
       */
      function alreadyRestored(row) {
        return row.querySelector("[data-wat-recovered]") !== null;
      }

      /**
       * The address of a repair record: one conversation, one position.
       *
       * Two conversations can name the same position the same way — "null|null" is
       * the top of every log that renders one row, and shared notice ids make far
       * richer collisions possible — so the chat is part of the key rather than a
       * field checked afterwards.
       */
      function restoredKey(chatKey, slot) {
        return String(chatKey || "") + "\u0000" + slot;
      }

      /**
       * Forget every repair record naming `entryKey`.
       *
       * A record is addressed by slot, but a revert is addressed by the row: after a
       * remount the row no longer sits where it sat when the record was written, so
       * waiting for a slot lookup would leave the record behind and the next pass
       * would try to repair a row that is whole again.
       */
      function dropRestored(entryKey) {
        for (const [slot, rec] of Array.from(restoredNotices)) {
          if (rec.key === entryKey) restoredNotices.delete(slot);
        }
      }

      /**
       * Undo a substitution on a row that is no longer a notice.
       *
       * This is the cancelled-delete case: WhatsApp shows a transient notice
       * preview, we substitute, the user hits Cancel and the original message
       * comes back — but our "deleted" block would stay on top of it and the entry
       * would remain marked as restored, blocking the real deletion that follows.
       */
      function revertRow(row) {
        try {
          const had =
            row.querySelector("[data-wat-recovered]") !== null ||
            row.classList.contains("wat-deleted-original") ||
            row.hasAttribute("data-wat-recovered-from");
          if (!had) return;

          for (const node of Array.from(row.querySelectorAll("[data-wat-recovered]"))) {
            node.remove();
          }
          for (const h of Array.from(row.querySelectorAll(".wat-deleted-original"))) {
            h.classList.remove("wat-deleted-original");
          }
          if (row.classList.contains("wat-deleted-original")) {
            row.classList.remove("wat-deleted-original");
          }
          row.classList.remove("wat-recovered-row");

          const eid = row.getAttribute("data-wat-recovered-from");
          if (eid) {
            row.removeAttribute("data-wat-recovered-from");
            const e = cache.get(eid);
            if (e) e.restoredAt = null;
            dropRestored(eid);
          }
        } catch (_) {
          /* a failed revert must never break indexing */
        }
      }

      /* ---- media rendering ------------------------------------------------------
         Resolves the cached blob for a message and shows it inside the restored
         block. Kept out of `substitute()` because the object URL arrives
         asynchronously: the block is inserted immediately (text is the part the user
         is waiting on) and the media fills in a moment later. */

      const SAVE_ICON =
        '<svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true" focusable="false">' +
        '<path fill="currentColor" d="M12 3v10.2l3.6-3.6L17 11l-5 5-5-5 1.4-1.4L12 13.2V3z"/>' +
        '<path fill="currentColor" d="M4 18h16v2H4z"/>' +
        "</svg>";

      function humanSize(bytes) {
        const b = Number(bytes) || 0;
        if (b < 1024) return `${b} B`;
        if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
        return `${(b / (1024 * 1024)).toFixed(1)} MB`;
      }

      /**
       * Save via a temporary anchor rather than chrome.downloads: a blob URL created
       * in this tab downloads fine through a normal click, so the extension needs no
       * `downloads` permission and the user keeps the normal save dialog.
       */
      function saveControl(rec) {
        const stamp = new Date(rec.at || Date.now()).toISOString().slice(0, 10);
        const name = `recovered-${stamp}-${String(rec.key).slice(-8)}.${rec.ext || "bin"}`;

        return util.el(
          "button",
          {
            class: "wat-recovered__save",
            type: "button",
            title: tr("content_save_as", "Save as $1", [name]),
            "aria-label": tr("content_save_recovered_file", "Save recovered file as $1", [name]),
            html: SAVE_ICON,
            onclick: (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              NS.media.urlFor(rec.key).then((url) => {
                if (!url) return;
                const a = document.createElement("a");
                a.href = url;
                a.download = name;
                a.rel = "noopener";
                document.body.appendChild(a);
                a.click();
                a.remove();
              });
            },
          },
          [util.el("span", { text: tr("content_save", "Save") })]
        );
      }

      function appendMedia(wrap, entry) {
        if (!NS.media) return;

        /* The container is only created once a blob actually exists. Creating it
           up-front left an empty `.wat-recovered__media` div in every recovered text
           message, which is dead markup in the DOM for every recovery, forever. */
        NS.media.get(entry.key).then((rec) => {
          if (!rec || !wrap.isConnected) return;
          return NS.media.urlFor(entry.key).then((url) => {
            /* The user may have switched chats while the blob was being read. */
            if (!url || !wrap.isConnected) return;

            const host = util.el("div", { class: "wat-recovered__media" });

            if (rec.kind === "image") {
              host.appendChild(
                util.el("img", {
                  class: "wat-recovered__preview",
                  src: url,
                  alt: tr("content_recovered_photo", "Recovered photo"),
                  loading: "lazy",
                })
              );
            } else if (rec.kind === "video" || rec.kind === "audio") {
              const player = document.createElement(rec.kind);
              player.className = "wat-recovered__player";
              player.src = url;
              player.controls = true;
              player.preload = "metadata";
              host.appendChild(player);
            } else {
              host.appendChild(
                util.el("div", {
                  class: "wat-recovered__file",
                  text: `${rec.mime || "file"} · ${humanSize(rec.size)}`,
                })
              );
            }

            host.appendChild(util.el("div", { class: "wat-recovered__actions" }, [saveControl(rec)]));
            wrap.appendChild(host);
          });
        });
      }

      /**
       * The elements that carry the notice wording, and which therefore have to be
       * hidden once the recovered block goes in.
       *
       * Usually that is one leaf span inside the bubble. It can also be the row
       * itself — the wording then lives only in an aria-label or is split across
       * nodes — and hiding the row would hide the recovered block too, since that is
       * appended to it. So in that case the row's children are picked individually
       * and the row is never hidden.
       */
      function noticeTargets(row, host) {
        if (host !== row) return [host];
        const kids = Array.from(row.children);
        const hits = kids.filter((c) => classify(c.getAttribute("aria-label") || c.textContent || ""));
        return hits.length ? hits : kids;
      }

      /**
       * Insert (or re-insert) the recovered block for `entry` on `row`.
       *
       * Idempotent on purpose: React removes the block on its next re-render of the
       * row, and this is also the repair path that puts it back. The `restoredAt`
       * timestamp is preserved so the popup keeps the original recovery time.
       *
       * `chatKey` is the conversation the recovery belongs to. It is remembered next
       * to the slot so a later pass can tell "the same position in the same chat"
       * from "the same pair of ids in a chat I only just opened".
       */
      function substitute(row, entry, slot, chatKey) {
        try {
          /* `findNoticeHost` walks up as well as down (WhatsApp sometimes carries the
             wording on an aria-label higher up the tree), so it can hand back an
             *ancestor* of the row. Hiding one of those would blank out the row, its
             siblings, or the whole conversation — never style anything that is not
             inside this row. */
          const found = findNoticeHost(row);
          const host = found && found !== row && row.contains(found) ? found : row;
          if (!host.parentNode) {
            NS.log("substitute: host has no parentNode", host);
            return false;
          }

          for (const target of noticeTargets(row, host)) {
            target.classList.add("wat-deleted-original");
          }

          const tag = util.el(
            "span",
            { class: "wat-recovered__tag", html: RECOVERED_ICON },
            [util.el("span", { text: tr("content_recovered_tag", "deleted message") })]
          );
          const head = util.el("div", { class: "wat-recovered__head" }, [tag]);

          const bits = [];
          if (entry.chat) bits.push(entry.chat);
          if (entry.at) {
            const d = new Date(entry.at);
            if (!Number.isNaN(d.getTime())) {
              bits.push(
                d.toLocaleString(undefined, {
                  day: "2-digit",
                  month: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                })
              );
            }
          }
          if (bits.length) {
            head.appendChild(
              util.el("span", { class: "wat-recovered__meta", text: bits.join(" · ") })
            );
          }

          const wrap = util.el("div", { class: "wat-recovered" }, [
            head,
            util.el("div", { class: "wat-recovered__text", text: entry.text }),
          ]);

          appendMedia(wrap, entry);

          wrap.setAttribute("data-wat-recovered", "1");
          /* Appended to the row rather than spliced in front of the notice: the
             notice sits inside the copyable-text block, and inserting there splits
             WhatsApp's own text node and leaves a stray wrapper behind every time the
             row re-renders. deleted-messages.css wraps it to its own line and styles
             it as a compact card aligned with the message side. */
          row.classList.add("wat-recovered-row");
          row.appendChild(wrap);

          row.setAttribute("data-wat-recovered-from", entry.key);
          entry.restoredAt = entry.restoredAt || Date.now();
          /* Only addressable records are worth keeping: without the chat the slot
             string could belong to any conversation the extension has ever seen. */
          if (slot && chatKey) {
            restoredNotices.set(restoredKey(chatKey, slot), {
              key: entry.key,
              chatKey,
              slot,
            });
          }
          return true;
        } catch (e) {
          NS.log("substitute failed:", e);
          return false;
        }
      }

      /** Undo a substitution everywhere — used when the feature is switched off. */
      function revertAll() {
        for (const node of Array.from(document.querySelectorAll("[data-wat-recovered]"))) {
          node.remove();
        }
        for (const host of Array.from(document.querySelectorAll(".wat-deleted-original"))) {
          host.classList.remove("wat-deleted-original");
        }
        for (const row of Array.from(document.querySelectorAll("[data-wat-recovered-from]"))) {
          const eid = row.getAttribute("data-wat-recovered-from");
          row.removeAttribute("data-wat-recovered-from");
          const e = eid ? cache.get(eid) : null;
          if (e) e.restoredAt = null;
        }
        restoredNotices.clear();
      }

      return {
        findNoticeHost,
        smallestNoticeContainer,
        alreadyRestored,
        restoredKey,
        dropRestored,
        revertRow,
        saveControl,
        appendMedia,
        noticeTargets,
        substitute,
        revertAll,
      };
    },
  };
})(window.WAT);
