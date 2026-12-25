/**
 * Feature registry + apply/dispatch engine.
 *
 * A feature is a plain object registered here. The engine guarantees:
 *   - apply() is idempotent (safe to call on every mutation)
 *   - apply() never throws out of the dispatcher
 *   - only enabled features run
 */
(function (NS) {
  "use strict";

  const features = new Map();
  let current = null;
  const dispatcher = new Set();

  NS.features = {
    /**
     * @param {string} id
     * @param {{name:string, description?:string, init?:Function, apply?:Function, teardown?:Function}} spec
     */
    register(id, spec) {
      features.set(id, { id, ...spec });
    },

    list() {
      return Array.from(features.values());
    },

    /** Called once on startup, after settings are known. */
    async initAll(settings) {
      for (const f of features.values()) {
        if (typeof f.init === "function") {
          try {
            f.init(settings);
          } catch (err) {
            NS.warn(`feature "${f.id}" init failed`, err);
          }
        }
      }
    },

    /** Called whenever the DOM changed or settings changed. */
    applyAll(settings) {
      current = settings;
      for (const f of features.values()) {
        if (settings && f.enabledBy && !f.enabledBy(settings)) continue;
        if (typeof f.apply !== "function") continue;
        try {
          f.apply(settings, current);
        } catch (err) {
          NS.warn(`feature "${f.id}" apply failed`, err);
        }
      }

      // Keep the documented onApply() contract: callbacks run once per pass,
      // after every feature has had its turn.
      for (const cb of dispatcher) {
        try {
          cb(settings);
        } catch (err) {
          NS.warn("apply callback failed", err);
        }
      }
    },

    /** Register a callback that fires after every applyAll(). */
    onApply(cb) {
      dispatcher.add(cb);
    },

    /** Force an apply pass (used by feature-to-feature signals). */
    refresh(settings) {
      this.applyAll(settings || current);
    },

    getSettings() {
      return current;
    },
  };
})(window.WAT);