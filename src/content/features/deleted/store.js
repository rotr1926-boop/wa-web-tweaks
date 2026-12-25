/**
 * Session-only persistence for the recovered-text cache.
 *
 * storage.session is memory-backed in Chrome and Firefox, so the cache survives
 * a tab reload without ever touching disk. Layout bookkeeping is deliberately
 * not persisted.
 */
(function (NS) {
  "use strict";

  NS.deletedStore = {
    create({ cache }) {
      let saveTimer = null;
      /**
       * Only the portable fields are written.
       *
       * Layout-derived bookkeeping is deliberately excluded: `data-id` is the only
       * durable identity, and everything measured about a slot means nothing in a
       * different layout (or after a reload), so persisting it only invites the
       * cross-session mismatches this feature used to have.
       */
      function schedulePersist(settings) {
        if (!settings.deleted.persistInSession) return;
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(async () => {
          saveTimer = null;
          try {
            const payload = [];
            for (const [k, v] of cache) {
              payload.push([
                k,
                {
                  key: v.key,
                  text: v.text,
                  at: v.at,
                  direction: v.direction,
                  chat: v.chat,
                  chatKey: v.chatKey,
                  meta: v.meta,
                },
              ]);
            }
            await chrome.storage.session.set({
              watDeletedCache: payload.slice(-(settings.deleted.maxCached || 2000)),
            });
          } catch (err) {
            /* storage.session may be unavailable; in-memory cache still works */
          }
        }, 800);
      }

      async function restoreFromSession(settings) {
        if (!settings.deleted.persistInSession) return;
        try {
          const got = await chrome.storage.session.get("watDeletedCache");
          const payload = got.watDeletedCache;
          if (Array.isArray(payload)) {
            for (const [k, v] of payload) {
              if (v && typeof v.text === "string") cache.set(k, v);
            }
            NS.log("restored", cache.size, "cached messages from session");
          }
        } catch (_) {
          /* ignore */
        }
      }

      return { schedulePersist, restoreFromSession };
    },
  };
})(window.WAT);
