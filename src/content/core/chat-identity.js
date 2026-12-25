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
 *   4. The chat JID in IndexedDB (`model-storage` message store keys are
 *      `false_<chatJid>_<messageId>` while current clients render bare message
 *      ids in the DOM). This is the normal path on current WhatsApp Web: it
 *      gives the phone number / @lid / group JID even when contacts share a
 *      display name.
 *   5. An explicit non-JID data-* chat-id attribute on the pane (older builds).
 *   6. The contact display name from the conversation header (only when no
 *      stable identifier can be obtained).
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
    /(theme|wallpaper|background|color|mode|state|status|tab|fade|anim|transition|icon|open|close|active|selected|visible|hidden|expanded|collapsed|focus|hover)/i;
  /** Values that identify the pane or its decoration, not a conversation. */
  const GENERIC_CHAT_VALUE_RE =
    /^(chat|chat-list|conversation|conversations|main|panel|default|__default__|true|false|light|dark|none|null|undefined|loading|ready|open|closed|on|off|yes|no|enabled|disabled|visible|hidden|active|inactive)$/i;
  /**
   * Attribute names that could carry a real non-JID chat identifier. Broad
   * "name contains chat" matching is not enough: current clients stamp flags
   * like data-chat-open="1" on the shared pane, and treating "1" as a chat key
   * made every conversation share one per-chat background (the global default
   * was then overridden everywhere by that chat's wallpaper).
   */
  const CHAT_ID_ATTR_RE =
    /^data-(?:(?:chat|conversation|contact|current)[-_](?:id|jid|wid)|(?:chat|conversation)[-_]?(?:jid|wid))$/i;

  function looksLikeStateValue(value) {
    const v = String(value || "").trim();
    if (!v || v.length > 120) return true;
    if (GENERIC_CHAT_VALUE_RE.test(v) || WALLPAPER_VALUE_RE.test(v)) return true;
    // Short numeric/boolean-ish values are pane flags, not chat identifiers.
    return /^(?:\d{1,3}|on|off|yes|no|true|false)$/i.test(v);
  }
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

  /* ---- IndexedDB fallback (WhatsApp model-storage) ----------------------
     Current WhatsApp Web builds no longer put the chat JID in the DOM:
     message data-id values are bare message ids, while the chat's real JID
     (a phone number @c.us, a privacy @lid, or a group @g.us) lives in the
     `model-storage` IndexedDB. Its `message` store keys are of the form
     `false_<chatJid>_<messageId>` / `true_<chatJid>_<messageId>` (the DOM
     data-id is the trailing message id). Reading that key gives every chat a
     unique, rename-proof identity even when two contacts share a name. The
     lookup is asynchronous; results are cached per visible message id and a
     watcher re-apply is requested when they arrive. */

  const IDB_NAME = "model-storage";
  const IDB_MAX_SCAN = 120000;
  const IDB_TIME_BUDGET_MS = 1800;
  const storeJidByMsgId = new Map(); // msgid -> canonical JID
  const nameJidCache = new Map(); // normalized unique chat name -> canonical JID
  const sigJidCache = new Map(); // chat signature -> canonical JID | null
  let storeLookup = null; // { sig, promise }
  let storeUnavailable = false;

  function simpleNorm(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }

  function canonicalJid(jid) {
    return String(jid || "")
      .trim()
      .replace(/@s\.whatsapp\.net$/i, "@c.us");
  }

  function storeKeyToString(key) {
    if (typeof key === "string") return key;
    if (Array.isArray(key)) {
      return key
        .map((part) => (typeof part === "string" ? part : ""))
        .filter(Boolean)
        .join("_");
    }
    if (key && typeof key === "object" && typeof key._serialized === "string") {
      return key._serialized;
    }
    return "";
  }

  /** Extract the canonical chat JID from a message-store key / bare JID. */
  function parseStoreChatJid(key) {
    const s = storeKeyToString(key);
    if (!s) return null;
    const m = /^(?:true|false)_([^_]+@[^_]+)_/.exec(s);
    if (m) {
      const jid = cleanJid(m[1]);
      if (jid) return canonicalJid(jid);
    }
    JID_RE.lastIndex = 0;
    const g = JID_RE.exec(s);
    return g ? canonicalJid(g[0]) : null;
  }

  /** Bare message ids from the rendered rows (legacy compound ids extracted). */
  function visibleMessageIds(main) {
    if (!main || typeof main.querySelectorAll !== "function") return [];
    let nodes;
    try {
      nodes = Array.from(main.querySelectorAll("[data-id]"));
    } catch (_) {
      return [];
    }
    const out = [];
    for (const node of nodes) {
      if (out.length >= 12) break;
      const raw = node.getAttribute ? node.getAttribute("data-id") : null;
      if (!raw) continue;
      let value = String(raw).trim();
      if (!value) continue;
      const legacy = /^(?:true|false)_[^_]+@[^_]+_(.+)$/i.exec(value);
      if (legacy) value = legacy[1];
      if (value.length < 8 || value.length > 120) continue;
      if (!/^[A-Za-z0-9_-]+$/.test(value)) continue;
      if (!out.includes(value)) out.push(value);
    }
    return out;
  }

  function chatSignature(main) {
    const label = headerName();
    return simpleNorm(label) + "|" + visibleMessageIds(main).join(",");
  }

  function cachedJidForVisible(main) {
    for (const id of visibleMessageIds(main)) {
      const jid = storeJidByMsgId.get(id);
      if (jid) return jid;
    }
    return null;
  }

  function storeNameFor(db, kind) {
    let names = [];
    try {
      names = Array.from(db.objectStoreNames || []);
    } catch (_) {
      return null;
    }
    const pairs = names.map((n) => [n, String(n).toLowerCase()]);
    if (kind === "message") {
      const exact = pairs.find(([, n]) => n === "message");
      if (exact) return exact[0];
      const fuzzy = pairs.find(
        ([, n]) =>
          /^messages?$/.test(n) ||
          (/message/.test(n) && !/range|reaction|receipt|event|state|metadata/.test(n))
      );
      return fuzzy ? fuzzy[0] : null;
    }
    const exact = pairs.find(([, n]) => n === "chat");
    if (exact) return exact[0];
    const fuzzy = pairs.find(
      ([, n]) => /^chats?$/.test(n) || (/chat/.test(n) && !/list|preview|state|metadata/.test(n))
    );
    return fuzzy ? fuzzy[0] : null;
  }

  function chatRecordName(value) {
    if (!value || typeof value !== "object") return "";
    for (const k of ["name", "formattedTitle", "subject", "title", "displayName"]) {
      if (typeof value[k] === "string" && value[k].trim()) return value[k];
    }
    const contact = value.contact;
    if (contact && typeof contact === "object") {
      for (const k of ["name", "formattedName", "pushname", "shortName"]) {
        if (typeof contact[k] === "string" && contact[k].trim()) return contact[k];
      }
    }
    return "";
  }

  function openModelStorage() {
    return new Promise((resolve) => {
      if (storeUnavailable) return resolve(null);
      const idb = typeof indexedDB !== "undefined" ? indexedDB : null;
      if (!idb || typeof idb.open !== "function") return resolve(null);
      let settled = false;
      const done = (db) => {
        if (settled) return;
        settled = true;
        resolve(db || null);
      };
      const doOpen = () => {
        let req;
        try {
          req = idb.open(IDB_NAME);
        } catch (_) {
          storeUnavailable = true;
          return done(null);
        }
        req.onerror = () => {
          storeUnavailable = true;
          done(null);
        };
        req.onblocked = () => done(null);
        req.onupgradeneeded = () => {
          /* Missing database: abort so we never create an empty model-storage. */
          try {
            if (req.transaction) req.transaction.abort();
          } catch (_) {}
          done(null);
        };
        req.onsuccess = () => {
          const db = req.result;
          if (req.transaction && req.transaction.aborted) return done(null);
          done(db);
        };
      };
      if (typeof idb.databases === "function") {
        let p;
        try {
          p = idb.databases();
        } catch (_) {
          return doOpen();
        }
        Promise.resolve(p)
          .then((list) => {
            if (Array.isArray(list) && !list.some((d) => d && d.name === IDB_NAME)) {
              done(null);
            } else {
              doOpen();
            }
          })
          .catch(doOpen);
      } else {
        doOpen();
      }
    });
  }

  function chatCandidatesByName(db, storeName, norm) {
    return new Promise((resolve) => {
      let tx;
      try {
        tx = db.transaction(storeName, "readonly");
      } catch (_) {
        return resolve([]);
      }
      let req;
      try {
        req = tx.objectStore(storeName).openCursor();
      } catch (_) {
        return resolve([]);
      }
      const found = new Set();
      let seen = 0;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        resolve(Array.from(found));
      };
      req.onerror = finish;
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return finish();
        seen++;
        try {
          let jid = parseStoreChatJid(cur.key);
          const value = cur.value;
          if (!jid && value && typeof value === "object") {
            for (const field of ["id", "jid", "chatId"]) {
              if (value[field] != null) {
                jid = parseStoreChatJid(value[field]);
                if (jid) break;
              }
            }
          }
          const name = chatRecordName(value);
          if (jid && name && simpleNorm(name) === norm) found.add(jid);
        } catch (_) {}
        if (seen >= 50000) return finish();
        try {
          cur.continue();
        } catch (_) {
          finish();
        }
      };
    });
  }

  function matchCandidatesInMessages(db, storeName, candidates, msgIds) {
    return new Promise((resolve) => {
      let tx;
      try {
        tx = db.transaction(storeName, "readonly");
      } catch (_) {
        return resolve(null);
      }
      const store = tx.objectStore(storeName);
      const checks = [];
      for (const jid of candidates) {
        for (const id of msgIds) {
          for (const prefix of ["false", "true"]) {
            let req;
            try {
              req = store.get(prefix + "_" + jid + "_" + id);
            } catch (_) {
              continue;
            }
            checks.push(
              new Promise((res) => {
                req.onsuccess = () => res(req.result !== undefined ? jid : null);
                req.onerror = () => res(null);
              })
            );
          }
        }
      }
      if (!checks.length) return resolve(null);
      Promise.all(checks)
        .then((vals) => resolve(vals.find(Boolean) || null))
        .catch(() => resolve(null));
    });
  }

  function scanMessageStoreForMsgIds(db, storeName, msgIds) {
    return new Promise((resolve) => {
      let tx;
      try {
        tx = db.transaction(storeName, "readonly");
      } catch (_) {
        return resolve(null);
      }
      let req;
      try {
        req = tx.objectStore(storeName).openCursor(null, "prev");
      } catch (_) {
        return resolve(null);
      }
      const wanted = new Set(msgIds);
      const start = Date.now();
      let seen = 0;
      let finished = false;
      const finish = (jid) => {
        if (finished) return;
        finished = true;
        try {
          tx.abort();
        } catch (_) {}
        resolve(jid || null);
      };
      req.onerror = () => finish(null);
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return finish(null);
        seen++;
        const key = storeKeyToString(cur.key);
        if (key) {
          for (const id of wanted) {
            if (key === id || key.endsWith("_" + id)) {
              const jid = parseStoreChatJid(key);
              if (jid) return finish(jid);
            }
          }
        }
        if (seen >= IDB_MAX_SCAN || Date.now() - start > IDB_TIME_BUDGET_MS) {
          return finish(null);
        }
        try {
          cur.continue();
        } catch (_) {
          finish(null);
        }
      };
    });
  }

  async function resolveChatJidFromStore(main) {
    const msgIds = visibleMessageIds(main);
    const label = headerName();
    const norm = label ? simpleNorm(label) : "";
    const db = await openModelStorage();
    if (!db) return null;
    try {
      const msgStore = storeNameFor(db, "message");
      const chatStore = storeNameFor(db, "chat");
      let candidates = [];
      if (chatStore && norm) candidates = await chatCandidatesByName(db, chatStore, norm);
      if (candidates.length === 1) return { jid: candidates[0], uniqueName: true };
      if (msgStore && candidates.length > 1 && msgIds.length) {
        const hit = await matchCandidatesInMessages(db, msgStore, candidates, msgIds);
        if (hit) return { jid: hit, uniqueName: false };
      }
      if (msgStore && msgIds.length) {
        const byMsg = await scanMessageStoreForMsgIds(db, msgStore, msgIds);
        if (byMsg) return { jid: byMsg, uniqueName: false };
      }
      return null;
    } finally {
      try {
        db.close();
      } catch (_) {}
    }
  }

  function ensureStoreLookup(main) {
    if (storeUnavailable) return Promise.resolve(null);
    const sig = chatSignature(main);
    if (storeLookup && storeLookup.sig === sig) return storeLookup.promise;
    if (sigJidCache.has(sig)) return Promise.resolve(sigJidCache.get(sig));
    const ids = visibleMessageIds(main);
    const label = headerName();
    const norm = label ? simpleNorm(label) : "";
    let p;
    p = resolveChatJidFromStore(main)
      .then((res) => {
        if (res && res.jid) {
          for (const id of ids) storeJidByMsgId.set(id, res.jid);
          if (res.uniqueName && norm) nameJidCache.set(norm, res.jid);
          sigJidCache.set(sig, res.jid);
        } else {
          sigJidCache.set(sig, null);
        }
        if (NS.watcher && typeof NS.watcher.requestApply === "function") {
          try {
            NS.watcher.requestApply("chat-id-store");
          } catch (_) {}
        }
        return res ? res.jid : null;
      })
      .catch(() => null)
      .then((jid) => {
        if (storeLookup && storeLookup.promise === p) storeLookup = null;
        return jid;
      });
    storeLookup = { sig, promise: p };
    return p;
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
        // Static UI chrome labels that also live in the header (avatar button
        // titles, menu items, call buttons) must never become the chat name;
        // "Profile details" used to key every chat to one shared background.
        const isUiLabel =
          /^(?:profile details|contact info|contact details|back|close|menu|more|more options|search|video call|voice call|call|mute|unmute|mute notifications|block|unblock|block contact|delete|delete chat|new chat|chats|chat|settings|info|details|community|communities|channels|status|archived|archive|starred|favorites|favourites|media|links|docs|dettagli profilo|info contatto|indietro|chiudi|cerca|chiamata|videochiamata|silenzia|blocca|elimina|nuova chat|impostazioni|comunità|canali|archivio|preferiti)$/i.test(
            clean
          );
        if (clean && clean.length <= 64 && !isStatus && !isUiLabel) return clean;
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
        const jid = canonicalJid(jidHit.jid);
        return {
          key: jid,
          jid,
          label: headerName() || jid,
          source: jidHit.source,
        };
      }

      // Current WhatsApp Web strips JIDs from the DOM; resolve the chat JID
      // from model-storage IndexedDB (message store keys carry it) using the
      // visible message ids. Wait-free: cached synchronously, lookup kicked
      // asynchronously and re-applied when it lands.
      const mainForStore = NS.S.pick(NS.S.main);
      const storedJid = cachedJidForVisible(mainForStore);
      if (storedJid) {
        return {
          key: storedJid,
          jid: storedJid,
          label: headerName() || storedJid,
          source: "indexeddb",
        };
      }
      const headerText = headerName();
      const normName = headerText ? simpleNorm(headerText) : "";
      if (normName) {
        const byName = nameJidCache.get(normName);
        if (byName) {
          return {
            key: byName,
            jid: byName,
            label: headerText || byName,
            source: "indexeddb",
          };
        }
      }
      if (mainForStore) {
        const sig = chatSignature(mainForStore);
        if (sigJidCache.has(sig)) {
          const cached = sigJidCache.get(sig);
          if (cached) {
            return {
              key: cached,
              jid: cached,
              label: headerText || cached,
              source: "indexeddb",
            };
          }
        } else {
          ensureStoreLookup(mainForStore);
        }
      }

      // Explicit non-JID chat-id attributes only. Pane state flags such as
      // data-chat-open="1" or data-chat-theme="default" are shared by every
      // chat and must never become a chat key; data-chat-id="chat-xyz" and
      // similar explicit identifiers are still accepted.
      const main = NS.S.pick(NS.S.main);
      if (main) {
        for (const attr of main.attributes) {
          const name = String(attr.name || "");
          if (!name.startsWith("data-")) continue;
          if (UI_STATE_ATTR_RE.test(name)) continue;
          if (!CHAT_ID_ATTR_RE.test(name)) continue;
          const value = String(attr.value || "").trim();
          if (looksLikeStateValue(value)) continue;
          return {
            key: value,
            jid: null,
            label: headerName() || value,
            source: "attr:" + name,
          };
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
    parseStoreChatJid,
    visibleMessageIds,

    /**
     * Like identify(), but waits for the model-storage IndexedDB lookup when
     * the DOM does not carry a JID (used by the popup's Detect/Apply path so
     * per-chat entries are saved under the unique chat JID, never the name).
     */
    async identifyAsync() {
      if (!hasOpenConversation()) return null;
      const fast = this.identify();
      if (fast && fast.jid) return fast;
      const main = NS.S.pick(NS.S.main);
      if (main && !storeUnavailable) {
        try {
          await ensureStoreLookup(main);
        } catch (_) {
          /* fall back to whatever identify() reports */
        }
      }
      return this.identify();
    },
  };
})(window.WAT);
