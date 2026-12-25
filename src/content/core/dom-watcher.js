/**
 * SPA lifecycle watcher — the piece that makes the extension keep working.
 *
 * WhatsApp Web is a React single-page app. Switching chats NEVER reloads the page,
 * so a content script injected once would go stale after the first navigation.
 * This module watches for the three things that matter:
 *
 *   1. DOM mutations          → re-run features (debounced; WA mutates constantly)
 *   2. Route changes           → re-run features (chat opened/closed)
 *   3. App remount             → full re-init (#app replaced by login/logout/update)
 */
(function (NS) {
  "use strict";

  /** Mutations arrive in bursts; coalesce them into one pass per frame-ish. */
  const MUTATION_DEBOUNCE_MS = 120;

  let observer = null;
  let appRoot = null;
  let rebindTimer = null;
  let mutationTimer = null;
  let remountObserver = null;
  let bodyObserver = null;
  let bodyObserverTarget = null;
  let historyPatched = false;
  let lastHref = location.href;
  let unmounted = false;

  /** Fires when #app is torn down and rebuilt (logout, account switch, forced update). */
  const remountListeners = new Set();
  /** Features that need the raw mutation records, e.g. to spot a changed message row. */
  const mutationListeners = new Set();

  /** Buffered records between mutations and the next apply pass. */
  let recordBuffer = [];

  function schedule(reason) {
    if (unmounted) return;
    if (mutationTimer) clearTimeout(mutationTimer);
    mutationTimer = setTimeout(() => {
      mutationTimer = null;
      const batch = recordBuffer;
      recordBuffer = [];

      // Let features react to the raw records before the apply pass runs.
      if (batch.length) {
        for (const cb of mutationListeners) {
          try {
            cb(batch);
          } catch (err) {
            NS.warn("mutation listener failed", err);
          }
        }
      }

      try {
        NS.features.applyAll(NS.features.getSettings());
      } catch (err) {
        NS.warn("apply pass failed", err);
      }
      if (NS.debugEnabled) NS.log("apply pass after", reason);
    }, MUTATION_DEBOUNCE_MS);
  }

  function onMutations(records) {
    // Hard cap: a pathological burst must not grow the buffer without bound.
    if (recordBuffer.length < 2000) recordBuffer.push(...records);
    schedule("mutation");
  }

  /** Bind the observer to whatever currently acts as the app root. */
  function bind() {
    if (unmounted) return;

    const next = NS.S.pick(NS.S.appRoot) || document.body;
    if (!next) return;

    if (observer && next === appRoot) return;

    if (observer) {
      observer.disconnect();
      observer = null;
    }

    appRoot = next;
    observer = new MutationObserver(onMutations);
    observer.observe(appRoot, {
      childList: true,
      subtree: true,
      /* A message turning into a "this message was deleted" notice is often
         nothing more than the text node's data being replaced, which is a
         characterData mutation — without it the transition is invisible until
         some unrelated mutation happens to come along, and the recovery debounce
         never starts. */
      characterData: true,
      attributes: true,
      /* `aria-label` because WhatsApp frequently carries the notice wording
         only there. The 120ms coalescing below absorbs the extra volume. */
      attributeFilter: ["data-id", "class", "aria-label", "data-asset-chat-background-light"],
    });

    NS.log("observer bound to", appRoot);
    schedule("bind");
  }

  /**
   * Detect app remount. React replacing #app wholesale is the signal that we are
   * on a fresh session and any cached DOM references must be thrown away.
   *
   * The observer must cover body *descendants*: #app is replaced inside <body>,
   * not as a child of <html>, so watching documentElement with childList only
   * (the previous behaviour) missed logout/login and account switches entirely.
   */
  function checkRemount() {
    if (unmounted) return;
    bindBodyObserver();
    const root = NS.S.pick(NS.S.appRoot);
    if (root && root !== appRoot) {
      NS.log("app root changed — re-initialising");
      bind();
      for (const cb of remountListeners) {
        try {
          cb();
        } catch (err) {
          NS.warn("remount listener failed", err);
        }
      }
    }
  }

  function bindBodyObserver() {
    if (unmounted || !document.body) return;
    if (bodyObserver && bodyObserverTarget === document.body) return;
    if (bodyObserver) bodyObserver.disconnect();
    bodyObserverTarget = document.body;
    bodyObserver = new MutationObserver(checkRemount);
    bodyObserver.observe(document.body, { childList: true });
  }

  function watchForRemount() {
    if (remountObserver) return;
    remountObserver = new MutationObserver(checkRemount);
    // <head>/<body> replacement and anything else directly under <html>.
    remountObserver.observe(document.documentElement, { childList: true });
    bindBodyObserver();
  }

  function onRouteChange() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    NS.log("route change →", lastHref);
    schedule("route");
  }

  /** WhatsApp uses both hash routing and the History API. Cover all three. */
  function patchHistory() {
    if (historyPatched) return;
    historyPatched = true;
    const originalPush = history.pushState;
    const originalReplace = history.replaceState;
    history.pushState = function (...args) {
      const result = originalPush.apply(this, args);
      onRouteChange();
      return result;
    };
    history.replaceState = function (...args) {
      const result = originalReplace.apply(this, args);
      onRouteChange();
      return result;
    };
    window.addEventListener("hashchange", onRouteChange);
    window.addEventListener("popstate", onRouteChange);
  }

  NS.watcher = {
    start() {
      if (observer) return;

      unmounted = false;
      patchHistory();
      watchForRemount();
      bind();

      // #app may not exist yet at document_start; retry until it shows up.
      let attempts = 0;
      rebindTimer = setInterval(() => {
        attempts += 1;
        const root = NS.S.pick(NS.S.appRoot);
        if (root) {
          clearInterval(rebindTimer);
          rebindTimer = null;
          if (root !== appRoot) bind();
          schedule("rebind");
        } else if (attempts > 120) {
          clearInterval(rebindTimer);
          rebindTimer = null;
          NS.warn("app root never appeared — extension idle");
        }
      }, 250);
    },

    stop() {
      unmounted = true;
      if (observer) observer.disconnect();
      if (remountObserver) remountObserver.disconnect();
      if (bodyObserver) bodyObserver.disconnect();
      if (rebindTimer) clearInterval(rebindTimer);
      if (mutationTimer) clearTimeout(mutationTimer);
      observer = null;
      remountObserver = null;
      bodyObserver = null;
      bodyObserverTarget = null;
      appRoot = null;
      rebindTimer = null;
      mutationTimer = null;
      recordBuffer = [];
    },

    /** Feature hooks: called when the React app is rebuilt from scratch. */
    onRemount(cb) {
      remountListeners.add(cb);
    },

    /** Feature hooks: called with the batch of MutationRecords before each pass. */
    onMutations(cb) {
      mutationListeners.add(cb);
    },

    /** Ask for an immediate pass instead of waiting for the debounce. */
    requestApply(reason) {
      schedule(reason || "manual");
    },

    isRunning() {
      return !!observer && !unmounted;
    },
  };
})(window.WAT);