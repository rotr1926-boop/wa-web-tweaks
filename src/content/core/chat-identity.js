/**
 * Identify "which chat am I looking at right now".
 *
 * Per-chat backgrounds and recovery need a stable key for each conversation.
 * WhatsApp does not document an extension API for the open chat, so we probe
 * several strategies in order of reliability:
 *
 *   1. A JID visible in the URL (hash or query). WhatsApp uses these for
 *      "open in new tab" links and shared chat URLs.
 *   2. An explicit data-* attribute carrying a JID on the pane/header, if a
 *      future build exposes one.
 *   3. The chat JID embedded in message `data-id` attributes:
 *      `false_<jid>_<message-id>` / `true_<jid>_<message-id>`. This works on
 *      every chat that has at least one rendered message and survives contact
 *      renames.
 *   4. A non-JID data-* chat attribute on the pane (older builds / variants).
 *   5. The contact display name from the conversation header (fallback for
 *      empty chats or DOM rewrites that hide all of the above).
 *
 * JID keys are preferred because renaming a contact then keeps its background
 * and recovery link intact. Legacy entries keyed by the display name are still
 * matched by the popup and content script and migrated to the JID when the
 * conversation is detected.
 */
(function (NS) {
  "use strict";

  const JID_PATTERN =
    "[0-9A-Za-z.+:-]+@(?:c\\.us|g\\.us|s\\.whatsapp\\.net|newsletter|lid)";
  const JID_RE = new RegExp(JID_PATTERN, "gi");
  const JID_FULL_RE = new RegExp("^" + JID_PATTERN + "$", "i");
  const DATA_ID_JID_RE = new RegExp("^(?:true|false)_(" + JID_PATTERN + ")_", "i");
  const JID_TOKEN_RE = new RegExp("(?:^|[^0-9A-Za-z.+:-])(" + JID_PATTERN + ")", "i");

  /**
   * data-* attribute NAMES that describe the pane's UI state, never the chat.
   * Current clients stamp e.g. `data-chat-theme="default"` on the conversation
   * pane; treating that value as a chat key keyed every theme-default chat to
   * one shared "default" entry, so one chat's wallpaper appeared everywhere
   * (and alongside the global default looked like "two wallpapers").
   */
  const UI_STATE_ATTR_RE =
    /(theme|wallpaper|background|color|mode|state|status|tab|fade|anim|transition|icon)/i;
  /** Values that identify the pane or its decoration, not a conversation. */
  const GENERIC_CHAT_VALUE_RE =
    /^(chat|chat-list|conversation|conversations|main|panel|default|__default__|true|false|light|dark|none|null|undefined|loading|ready|open|closed)$/i;
  /** Values naming a wallpaper/theme asset, e.g. "default_chat_wallpaper". */
  const WALLPAPER_VALUE_RE = /(?:^|_)(?:wallpaper|theme|background|doodle)(?:_|$)/i;

  function cleanJid(value) {
    const s = typeof value === "string" ? value.trim() : "";
    if (!s) return null;
    if (DATA_ID_JID_RE.test(s)) return /^(?:true|false)_([^_]+@[^_]+)_/i.exec(s)?.[1] || null;
    if (JID_FULL_RE.test(s)) return s;
    const m = JID_TOKEN_RE.exec(s);
    return m ? m[1] : null;
  }

  function jidFromDataId(value) {
    const s = typeof value === "string" ? value.trim() : "";
    if (!s) return null;
    const m = DATA_ID_JID_RE.exec(s);
    if (m) return m[1];
    return JID_FULL_RE.test(s) ? s : null;
  }

  /** Pull every JID-looking token out of the current URL. */
  function jidsFromUrl() {
    const found = new Set();
    const haystack = String(typeof location !== "undefined" && location ? location.href : "");
    let m;
    JID_RE.lastIndex = 0;
    while ((m = JID_RE.exec(haystack)) !== null) found.add(m[0]);
    return Array.from(found);
  }

  /** JID attributes directly on an element (data-jid, data-id, ...). */
  function jidsFromAttributes(el, sourcePrefix) {
    const out = [];
    if (!el || !el.attributes) return out;
    const attrs = el.attributes;
    for (let i = 0; i < attrs.length; i++) {
      const attr = attrs[i];
      if (!attr || !String(attr.name || "").startsWith("data-")) continue;
      const jid = cleanJid(attr.value);
      if (jid) out.push({ jid, source: (sourcePrefix || "attr:") + attr.name });
    }
    return out;
  }

  /** Most common / first JID found in rendered message data-id attributes. */
  function jidsFromMessages(main) {
    if (!main || typeof main.querySelectorAll !== "function") return [];
    let nodes;
    try {
      nodes = Array.from(main.querySelectorAll("[data-id]"));
    } catch (_) {
      return [];
    }
    const counts = new Map();
    const first = new Map();
    let seen = 0;
    for (const node of nodes) {
      if (seen >= 40) break;
      seen++;
      const attr = node.getAttribute ? node.getAttribute("data-id") : null;
      const jid = jidFromDataId(attr);
      if (!jid) continue;
      counts.set(jid, (counts.get(jid) || 0) + 1);
      if (!first.has(jid)) first.set(jid, node);
    }
    if (!counts.size) return [];
    let best = null;
    let bestCount = -1;
    for (const [jid, count] of counts) {
      if (count > bestCount) {
        best = jid;
        bestCount = count;
      }
    }
    return best ? [{ jid: best, source: "message-data-id" }] : [];
  }

  /** The contact name shown in the open conversation header. */
  function headerName() {
    const header = NS.S.pick(NS.S.conversationHeader);
    if (!header) return null;

    for (const sel of NS.S.contactName) {
      let nodes;
      try {
        nodes = header.querySelectorAll(sel);
      } catch (_) {
        continue;
      }
      /* Every match, not just the first: the status line often sits in an
       * element matched by the same selector as the name, and stopping at the
       * first (rejected) match would lose the name entirely. */
      for (const node of nodes) {
        const title = node.getAttribute("title") || node.textContent || "";
        const clean = title.replace(/\s+/g, " ").trim();
        // Guard against picking up "Back", timestamps, or the status line
        // ("last seen today at 2:33 PM", "online", "typing...").
        const isStatus =
          /^(last seen|online|typing|recording|click here|is typing)/i.test(clean) ||
          /^\d{1,2}:\d{2}/.test(clean);
        if (clean && clean.length <= 64 && !isStatus) return clean;
      }
    }
    return null;
  }

  /** True when a conversation pane is actually open (vs. the empty-state page). */
  function hasOpenConversation() {
    const main = NS.S.pick(NS.S.main);
    if (!main) return false;
    // The empty state has no header with a contact title and no message rows.
    const hasHeader = !!NS.S.pick(NS.S.conversationHeader, main);
    const hasMessages = !!NS.S.pick(NS.S.messageRow, main);
    return hasHeader || hasMessages;
  }

  /**
   * The best JID we can prove for the open conversation, with its source, or
   * null when the DOM exposes only a display name.
   */
  function findJid() {
    const fromUrl = jidsFromUrl();
    if (fromUrl.length) return { jid: fromUrl[0], source: "url" };

    const main = NS.S.pick(NS.S.main);
    if (main) {
      const direct = jidsFromAttributes(main, "attr:");
      if (direct.length) return direct[0];
    }

    const header = NS.S.pick(NS.S.conversationHeader, main);
    if (header) {
      const attrs = jidsFromAttributes(header, "attr:");
      if (attrs.length) return attrs[0];
      for (const sel of NS.S.contactName) {
        let nodes;
        try {
          nodes = header.querySelectorAll(sel);
        } catch (_) {
          continue;
        }
        for (const node of nodes) {
          const found = jidsFromAttributes(node, "attr:");
          if (found.length) return found[0];
        }
      }
    }

    const fromMessages = jidsFromMessages(main);
    if (fromMessages.length) return fromMessages[0];
    return null;
  }

  function isJid(value) {
    return typeof value === "string" && JID_FULL_RE.test(value.trim());
  }

  NS.chat = {
    /**
     * @returns {{key:string, jid:string|null, label:string, source:string}|null}
     *   null means no conversation is open.
     */
    identify() {
      if (!hasOpenConversation()) return null;

      const jidHit = findJid();
      if (jidHit) {
        return {
          key: jidHit.jid,
          jid: jidHit.jid,
          label: headerName() || jidHit.jid,
          source: jidHit.source,
        };
      }

      // Any data-* attribute on the pane that looks like a chat id. Generic
      // values ("chat-list", "conversation", "default") and UI-state attributes
      // (chat theme, wallpaper) are rejected: they identify the pane or its
      // decoration, not the chat, and used to collapse every conversation into
      // one cache key.
      const main = NS.S.pick(NS.S.main);
      if (main) {
        for (const attr of main.attributes) {
          if (!attr.name.startsWith("data-")) continue;
          if (UI_STATE_ATTR_RE.test(attr.name)) continue;
          const value = String(attr.value || "").trim();
          if (!value || value.length > 120) continue;
          if (GENERIC_CHAT_VALUE_RE.test(value) || WALLPAPER_VALUE_RE.test(value)) continue;
          const nameLooksRelevant = /(chat|jid|wid|conversation)/i.test(attr.name);
          if (nameLooksRelevant) {
            return {
              key: value,
              jid: null,
              label: headerName() || value,
              source: "attr:" + attr.name,
            };
          }
        }
      }

      const name = headerName();
      if (name) {
        return { key: name, jid: null, label: name, source: "header" };
      }

      return {
        key: "__unknown__",
        jid: null,
        label: NS.i18n.t("content_unnamed_chat", "Unnamed chat"),
        source: "fallback",
      };
    },

    headerName,
    hasOpenConversation,
    jidFromDataId,
    findJid,
    isJid,
  };
})(window.WAT);
