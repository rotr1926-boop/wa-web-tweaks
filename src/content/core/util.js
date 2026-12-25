/**
 * Small shared helpers.
 */
(function (NS) {
  "use strict";

  NS.util = {
    debounce(fn, ms) {
      let t = null;
      return function (...args) {
        if (t) clearTimeout(t);
        t = setTimeout(() => {
          t = null;
          fn.apply(this, args);
        }, ms);
      };
    },

    throttle(fn, ms) {
      let last = 0;
      let pending = false;
      let lastArgs = null;
      return function (...args) {
        const now = Date.now();
        lastArgs = args;
        if (now - last >= ms) {
          last = now;
          fn.apply(this, args);
        } else if (!pending) {
          pending = true;
          setTimeout(() => {
            pending = false;
            last = Date.now();
            fn.apply(this, lastArgs);
          }, ms - (now - last));
        }
      };
    },

    /** Minimal element factory. */
    el(tag, attrs = {}, children = []) {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = v;
        else if (k === "html") node.innerHTML = v;
        else if (k.startsWith("on") && typeof v === "function") {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else node.setAttribute(k, v === true ? "" : String(v));
      }
      for (const child of [].concat(children)) {
        if (child === null || child === undefined) continue;
        node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
      }
      return node;
    },

    /** Add/remove a class only when the state actually changes. */
    setClass(node, className, on) {
      if (!node) return;
      if (on) node.classList.add(className);
      else node.classList.remove(className);
    },

    /** Stable, non-cryptographic string hash — used to key messages without an id. */
    hash(str) {
      let h = 5381;
      for (let i = 0; i < str.length; i++) {
        h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
      }
      return h.toString(36);
    },

    escapeRegex(str) {
      return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    },

    /** "#RRGGBB" / "#RGB" → [r,g,b] */
    hexToRgb(hex) {
      let h = String(hex || "").trim().replace(/^#/, "");
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      if (!/^[0-9a-f]{6}$/i.test(h)) return [0, 0, 0];
      return [
        parseInt(h.slice(0, 2), 16),
        parseInt(h.slice(2, 4), 16),
        parseInt(h.slice(4, 6), 16),
      ];
    },

    /** Normalise a label so "John Doe" and "john  doe" map to the same key. */
    normaliseLabel(s) {
      return String(s || "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
    },
  };
})(window.WAT);