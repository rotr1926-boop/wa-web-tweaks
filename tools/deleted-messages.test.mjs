/**
 * End-to-end tests for the deleted-message recovery feature.
 *
 * `row-sequence.test.mjs` proves the matching rules in isolation. This file proves
 * the feature that *calls* them still runs — because a matching core can be
 * perfect and the feature still be dead, which is exactly what happened: a
 * variable that existed in the apply loop's scope was read from inside a helper,
 * and every pass threw `ReferenceError: rows is not defined` before doing any
 * work. Nothing about that shows up in a syntax check, and nothing about it shows
 * up in the sequence tests.
 *
 * So this drives `apply()` against a small hand-built DOM, three times per
 * scenario: once with the message intact, once after it is deleted, once with the
 * notice matured. Any throw fails the test. Recovery results are asserted too, but
 * the primary assertion is "it ran".
 *
 *   node tools/deleted-messages.test.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));

let failed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(
    `${ok ? "pass" : "FAIL"}  ${name.padEnd(42)} ${
      ok ? JSON.stringify(got) : `${JSON.stringify(got)} (want ${JSON.stringify(want)})`
    }`
  );
};

/* ---- a DOM small enough to read, real enough to run the feature ---------- */

class El {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.attrs = new Map();
    this.children = [];
    this.parentElement = null;
    this._text = "";
    this.className = "";
    this.listeners = new Map();
  }

  /* --- attributes --- */
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k === "class") this.className = String(v);
  }
  getAttribute(k) {
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  hasAttribute(k) {
    return this.attrs.has(k);
  }
  removeAttribute(k) {
    this.attrs.delete(k);
    if (k === "class") this.className = "";
  }

  /** Iterable of {name, value}, the shape chat-identity.js probes for a chat id. */
  get attributes() {
    return Array.from(this.attrs, ([name, value]) => ({ name, value }));
  }

  get classList() {
    const self = this;
    const read = () => new Set(self.className.split(/\s+/).filter(Boolean));
    return {
      add(...cs) {
        const s = read();
        cs.forEach((c) => s.add(c));
        self.className = Array.from(s).join(" ");
      },
      remove(...cs) {
        const s = read();
        cs.forEach((c) => s.delete(c));
        self.className = Array.from(s).join(" ");
      },
      contains(c) {
        return read().has(c);
      },
      toggle(c, on) {
        if (on === undefined) return this.contains(c) ? (this.remove(c), false) : (this.add(c), true);
        return on ? (this.add(c), true) : (this.remove(c), false);
      },
    };
  }

  /* --- tree --- */
  appendChild(node) {
    if (node.parentElement) node.parentElement.removeChild(node);
    node.parentElement = this;
    this.children.push(node);
    return node;
  }
  removeChild(node) {
    const i = this.children.indexOf(node);
    if (i !== -1) this.children.splice(i, 1);
    node.parentElement = null;
    return node;
  }
  insertBefore(newNode, refNode) {
    if (refNode === null) {
      this.appendChild(newNode);
      return newNode;
    }
    const i = this.children.indexOf(refNode);
    if (i === -1) {
      this.appendChild(newNode);
      return newNode;
    }
    if (newNode.parentElement) newNode.parentElement.removeChild(newNode);
    newNode.parentElement = this;
    this.children.splice(i, 0, newNode);
    return newNode;
  }

  remove() {
    if (this.parentElement) this.parentElement.removeChild(this);
  }
  contains(node) {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }

  /**
   * Which way round two nodes are in the tree. The feature merges rows found by
   * different tests and has to put them back in the order the conversation is
   * painted in; bits 4 and 2 are DOCUMENT_POSITION_FOLLOWING and _PRECEDING.
   */
  compareDocumentPosition(other) {
    if (other === this) return 0;
    const path = (n) => {
      const out = [];
      let cur = n;
      while (cur) {
        const parent = cur.parentElement;
        out.unshift(parent ? parent.children.indexOf(cur) : 0);
        cur = parent;
      }
      return out;
    };
    const a = path(this);
    const b = path(other);
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (a[i] !== b[i]) return a[i] < b[i] ? 4 : 2;
    }
    return a.length < b.length ? 12 : 18;
  }
  get nextSibling() {
    if (!this.parentElement) return null;
    const i = this.parentElement.children.indexOf(this);
    return i >= 0 && i < this.parentElement.children.length - 1 ? this.parentElement.children[i + 1] : null;
  }

  get previousSibling() {
    if (!this.parentElement) return null;
    const i = this.parentElement.children.indexOf(this);
    return i > 0 ? this.parentElement.children[i - 1] : null;
  }

  get parentNode() {
    return this.parentElement;
  }

  get isConnected() {
    return this.parentElement !== null;
  }
  get descendants() {
    const out = [];
    for (const c of this.children) {
      out.push(c, ...c.descendants);
    }
    return out;
  }

  /* --- text --- */
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v) {
    this._text = String(v);
    this.children = [];
  }
  get innerText() {
    return this.textContent;
  }

  /* --- selectors: only what this feature uses --- */
  matches(sel) {
    const parts = sel.split(",").map((x) => x.trim()).filter(Boolean);
    for (const s of parts) {
      /* Descendant chain: the last step has to match here, the rest somewhere
         above. Real CSS returns chains in document order; without this the
         feature's structural selectors would silently never match. */
      if (/\s/.test(s)) {
        const steps = s.split(/\s+/).filter(Boolean);
        if (this.matches(steps[steps.length - 1]) && this.closest(steps.slice(0, -1).join(",")) !== null) {
          return true;
        }
        continue;
      }
      if (s === "#main") return this.getAttribute("id") === "main";
      if (s === "[data-id]") return this.hasAttribute("data-id");
      if (s === "#main [data-id]") return this.hasAttribute("data-id") && this.closest("#main") !== null;
      if (s === "#main header" || s === "header") return this.tagName === "HEADER";
      if (s === "#main header span[title]" || s === "span[title]") return this.tagName === "SPAN" && this.hasAttribute("title");
      if (s === "#main .message-in") return this.classList.contains("message-in");
      if (s === "#main .message-out") return this.classList.contains("message-out");
      if (s === "#main .message-in .text" || s === "#main .message-out .text" || s === "#main span.copyable-text" || s === ".text") return this.classList.contains("text");
      if (s === "#main .message-out .text") return this.classList.contains("text");
      if (s === "#main span.copyable-text") return this.classList.contains("text");
      if (s === "#main [dir]") return this.hasAttribute("dir");
      if (s === "#initial_startup") return false;
      if (s === "#app [class*='landing']") return false;
      // fallback: tag match or attribute/id/class
      const m = /^([a-zA-Z][\w-]*)?((?:[#.][\w-]+|\[[^\]]+\])*)$/.exec(s);
      if (!m) continue;
      if (m[1] && m[1].toUpperCase() !== this.tagName) continue;
      let ok = true;
      for (const tok of (m[2].match(/[#.][\w-]+|\[[^\]]+\]/g) || [])) {
        if (tok[0] === ".") { if (!this.classList.contains(tok.slice(1))) ok = false; }
        else if (tok[0] === "#") { if (this.getAttribute("id") !== tok.slice(1)) ok = false; }
        else {
          const inner = /^\[([\w-]+)(?:=["']?([^"']*)["']?)?\]$/.exec(tok);
          if (!inner || !this.hasAttribute(inner[1])) ok = false;
          else if (inner[2] !== undefined && this.getAttribute(inner[1]) !== inner[2]) ok = false;
        }
      }
      if (ok) return true;
    }
    return false;
  }

  _walk(root, out) {
    for (const c of root.children) {
      out.push(c);
      this._walk(c, out);
    }
    return out;
  }

  /**
   * Descendant chains and comma lists only — which is all the selectors this
   * feature uses. Each step searches the descendants of what the previous step
   * matched, so `pool` holds the roots for the next step, never the answers
   * themselves.
   */
  querySelectorAll(sel) {
    const all = this.descendants;
    const out = all.filter((el) => el.matches(sel));
    return out;
  }

  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }

  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener() {}

  createElement(tag) {
    const n = new El(tag);
    return n;
  }
  createTextNode(t) {
    const n = new El("#text");
    n.textContent = t;
    return n;
  }
  createTreeWalker(root, whatToShow) {
    const all = (root || this).descendants;
    let i = -1;
    return { nextNode: () => (i + 1 < all.length ? all[++i] : null) };
  }
}

/** Build a WhatsApp-shaped tree: #main > rows, each row > .message-in > .text. */
function buildDOM(rows) {
  const doc = new El("document");
  doc.body = new El("body");
  doc.appendChild(doc.body);
  const main = doc.createElement = (tag) => new El(tag);
  const mainEl = new El("div");
  mainEl.setAttribute("id", "main");
  doc.body.appendChild(mainEl);

  const header = new El("header");
  const title = new El("span");
  title.setAttribute("title", "Test Chat");
  header.appendChild(title);
  mainEl.appendChild(header);

  const built = rows.map((spec) => {
    const row = new El("div");
    row.setAttribute("role", "listitem");
    if (spec.id !== null && spec.id !== undefined) row.setAttribute("data-id", spec.id);
    const bubble = new El("div");
    bubble.setAttribute("class", spec.dir === "out" ? "message-out" : "message-in");
    const text = new El("span");
    text.setAttribute("class", "text");
    text.textContent = spec.text;
    bubble.appendChild(text);
    row.appendChild(bubble);
    mainEl.appendChild(row);
    return row;
  });


  doc.createElement = (tag) => new El(tag);
  doc.createTextNode = (t) => {
    const n = new El("#text");
    n.textContent = t;
    return n;
  };
  return { doc, mainEl, rowEls: built };
}

/* ---- the feature under test, in its own realm --------------------------- */

/**
 * Load the content scripts into a sandbox and return a handle for driving the
 * feature. `now` controls the notice debounce, so tests never have to sleep.
 */
function load({ deleted = true } = {}) {
  const timers = [];
  let clock = 1000;
  globalThis.__clock = 1000;

  const { doc, mainEl, rowEls } = buildDOM([]);
  const sandbox = {
    document: doc,
    NodeFilter: { SHOW_ELEMENT: 1 },
    location: { href: "https://web.whatsapp.com/", origin: "https://web.whatsapp.com", protocol: "https:" },
    history: { pushState() {}, replaceState() {} },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    setTimeout: (fn, ms) => {
      timers.push({ fn, at: clock + (ms || 0) });
      return timers.length;
    },
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    fetch: async () => ({ ok: false }),
    indexedDB: undefined,
    chrome: {
      runtime: {
        onMessage: { addListener() {} },
        getManifest: () => ({ version: "0.1.0" }),
        getURL: (p) => p,
      },
      storage: {
        onChanged: { addListener() {} },
        session: { get: async (d, f) => ({ __wa: f }), set: async () => {}, remove: async () => {} },
        local: { get: async (d, f) => ({ __wa: f }), set: async () => {}, remove: async () => {} },
        sync: { get: async (d, f) => ({ __wa: f }), set: async () => {}, remove: async () => {} },
      },
    },
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};

  /* The sandbox clock, not the wall clock. `realNow` used to be bound to
     `Date.now`, which ignores its argument: Date.now() then returned real time
     and the 500ms notice debounce never matured inside a 90ms test run. */
  const RealDate = Date;
  sandbox.Date = Object.assign(
    function Date(...a) {
      return a.length ? new RealDate(...a) : new RealDate(clock);
    },
    { now: () => clock, parse: RealDate.parse, UTC: RealDate.UTC }
  );

  const ctx = vm.createContext(sandbox);
  const scripts = [
    "src/shared/defaults.js",
    "src/shared/i18n.js",
    "src/content/namespace.js",
    "src/content/core/util.js",
    "src/content/core/selectors.js",
    "src/content/core/settings.js",
    "src/content/core/row-sequence.js",
    "src/content/core/media-cache.js",
    "src/content/core/chat-identity.js",
    "src/content/core/registry.js",
    "src/content/features/deleted/text.js",
    "src/content/features/deleted/rows.js",
    "src/content/features/deleted/render.js",
    "src/content/features/deleted/indicator.js",
    "src/content/features/deleted/store.js",
    "src/content/features/deleted-messages.js",
  ];
  for (const f of scripts) {
    vm.runInContext(readFileSync(join(here, "..", f), "utf8"), ctx, { filename: f });
  }

  const NS = sandbox.window.WAT;
  const settings = {
    deleted: {
      enabled: deleted,
      onlyIncoming: false,
      persistInSession: false,
      customPattern: "",
      maxCached: 2000,
      cacheMedia: false,
    },
    media: {},
  };
  /* Minimal watcher: collect the mutation callbacks, and expose apply(). */
  const mutationCbs = [];
  NS.watcher = {
    onMutations: (cb) => mutationCbs.push(cb),
    requestApply() {},
    start() {},
    stop() {},
    isRunning: () => true,
  };

  const errors = [];
  const feature = NS.features.list().find((f) => f.id === "deleted-messages");
  try {
    feature.init(settings);
  } catch (e) {
    errors.push(`init: ${e.message}`);
  }

  return {
    NS,
    errors,
    settings,
    /** Run one apply pass, reporting a throw as a test failure rather than a crash. */
    apply() {
      try {
        feature.apply(settings);
      } catch (e) {
        errors.push(`apply: ${e.message}`);
      }
    },
    /** Replace the log contents, as WhatsApp re-rendering would. */
    setRows(specs) {
      for (const el of rowEls) el.remove();
      rowEls.length = 0;
      for (const spec of specs) {
        const row = new El("div");
        row.setAttribute("role", "listitem");
        if (spec.id !== null) row.setAttribute("data-id", spec.id);
        const bubble = new El("div");
        bubble.setAttribute("class", spec.dir === "out" ? "message-out" : "message-in");
        const text = new El("span");
        text.setAttribute("class", "text");
        text.textContent = spec.text;
        bubble.appendChild(text);
        row.appendChild(bubble);
        mainEl.appendChild(row);
        rowEls.push(row);
      }
    },
    rowEls,
    mainEl,
    /** Rename the open conversation, as switching chats does. */
    setChatTitle(title) {
      const el = doc.querySelector("#main header span[title]");
      if (el) el.setAttribute("title", title);
    },
    /** Move the debounce past the 500ms notice threshold. */
    mature() {
      clock += 1000;
    },
    stats() {
      return NS.deleted.stats();
    },
    recoveredText() {
      return Array.from(doc.querySelectorAll("[data-wat-recovered]")).map(
        (n) => n.textContent
      );
    },
  };
}

/* ---- the scenarios ------------------------------------------------------ */

const NOTICE = "This message was deleted";

/* 1. An intact message must be cached and must NOT be restored. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "hello there", dir: "in" },
    { id: "true_B", text: "unrelated", dir: "in" },
  ]);
  t.apply();
  t.apply();
  check("intact: no errors", t.errors, []);
  check("intact: cached", t.stats().cached, 2);
  check("intact: nothing recovered", t.recoveredText(), []);
}

/* 2. The real case: a message is deleted and the notice recovers it. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "first", dir: "in" },
    { id: "true_X", text: "secret message", dir: "in" },
    { id: "true_C", text: "third", dir: "in" },
  ]);
  t.apply();
  /* X becomes a notice. The id stays in place, which is the common shape. */
  t.setRows([
    { id: "true_A", text: "first", dir: "in" },
    { id: "true_X", text: NOTICE, dir: "in" },
    { id: "true_C", text: "third", dir: "in" },
  ]);
  t.apply();
  check("recovery: no errors", t.errors, []);
  check("recovery: notice seen", t.stats().notices, 1);
  t.mature();
  t.apply();
  check("recovery: no errors after maturing", t.errors, []);
  check("recovery: text restored", t.recoveredText().length, 1);
  const rt = t.recoveredText();
  check("recovery: right text", rt.length ? rt[0].includes("secret message") : false, true);
  check("recovery: counted", t.stats().restored, 1);
}

/* 3. A notice whose data-id is shared by every deletion — the field failure. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "true_X", text: "middle", dir: "in" },
    { id: "true_Y", text: "other message", dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  /* Both deletions render with the same placeholder id. */
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "shared", text: NOTICE, dir: "in" },
    { id: "shared", text: NOTICE, dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  t.mature();
  t.apply();
  check("shared id: no errors", t.errors, []);
  check("shared id: both notices seen", t.stats().notices, 2);
  check("shared id: both recovered", t.stats().restored, 2);
  const text = t.recoveredText();
  check("shared id: first restored", text.some((s) => s.includes("middle")), true);
  check("shared id: second restored", text.some((s) => s.includes("other message")), true);
  check("shared id: counted as shared", t.stats().sharedNoticeIds, 1);
}

/* 4. A notice with no data-id at all must still be recoverable. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "true_X", text: "no id notice", dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: null, text: NOTICE, dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  t.mature();
  t.apply();
  check("id-less notice: no errors", t.errors, []);
  check("id-less notice: recovered", t.stats().restored, 1);
}

/* 5. A message arriving must not leave a claimable slot behind. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "true_X", text: "old", dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  /* A brand-new message lands exactly where X was: the diff cannot tell this from
     a deletion, so the feature has to withdraw the claim. */
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "true_M", text: "new message", dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  t.apply();
  check("in-place arrival: no errors", t.errors, []);
  check("in-place arrival: no pairing left", t.stats().pendingHints, 0);
}

/* 6. Scrolling the log must not recover anything. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "true_B", text: "two", dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
    { id: "true_D", text: "four", dir: "in" },
    { id: "true_E", text: "five", dir: "in" },
    { id: "true_F", text: "six", dir: "in" },
  ]);
  t.apply();
  /* Window slides forward: B and C leave the view, E and F enter it. */
  t.setRows([
    { id: "true_C", text: "three", dir: "in" },
    { id: "true_D", text: "four", dir: "in" },
    { id: "true_E", text: "five", dir: "in" },
    { id: "true_F", text: "six", dir: "in" },
    { id: "true_G", text: "seven", dir: "in" },
    { id: "true_H", text: "eight", dir: "in" },
  ]);
  t.apply();
  t.apply();
  t.mature();
  t.apply();
  check("scroll: no errors", t.errors, []);
  check("scroll: nothing recovered", t.stats().restored, 0);
  check("scroll: no pairing left", t.stats().pendingHints, 0);
}

/* 7. Older history loading above must not recover anything. */
{
  const t = load();
  t.setRows([
    { id: "true_C", text: "three", dir: "in" },
    { id: "true_D", text: "four", dir: "in" },
  ]);
  t.apply();
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "true_B", text: "two", dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
    { id: "true_D", text: "four", dir: "in" },
  ]);
  t.apply();
  t.apply();
  t.mature();
  t.apply();
  check("history load: no errors", t.errors, []);
  check("history load: nothing recovered", t.stats().restored, 0);
}

/* 8. Re-rendering a recovered row must repair it, not lose it. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "first", dir: "in" },
    { id: "true_X", text: "will be recovered", dir: "in" },
    { id: "true_C", text: "third", dir: "in" },
  ]);
  t.apply();
  t.setRows([
    { id: "true_A", text: "first", dir: "in" },
    { id: "true_X", text: NOTICE, dir: "in" },
    { id: "true_C", text: "third", dir: "in" },
  ]);
  t.apply();
  t.mature();
  t.apply();
  check("repair: recovered first", t.stats().restored, 1);
  /* React throws the block away and re-renders the same notice. */
  for (const node of t.rowEls) {
    for (const gone of node.querySelectorAll("[data-wat-recovered]")) gone.remove();
  }
  t.apply();
  check("repair: no errors", t.errors, []);
  check("repair: block is back", t.recoveredText().length, 1);
}

/* 9. A notice predating the extension is historical, not a failure. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "true_Z", text: NOTICE, dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  t.mature();
  t.apply();
  check("historical: no errors", t.errors, []);
  check("historical: counted", t.stats().historical, 1);
  check("historical: nothing recovered", t.stats().restored, 0);
}

/* 10. Only-incoming filtering is honoured. */
{
  const t = load();
  t.settings.deleted.onlyIncoming = true;
  t.setRows([
    { id: "false_X", text: "my own message", dir: "out" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  t.setRows([
    { id: "false_X", text: NOTICE, dir: "out" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  t.mature();
  t.apply();
  check("only-incoming: no errors", t.errors, []);
  check("only-incoming: outgoing filtered", t.stats().outgoingFiltered, 1);
  check("only-incoming: nothing recovered", t.stats().restored, 0);
}

/* 11. Turning the feature off must take every substitution back off. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "first", dir: "in" },
    { id: "true_X", text: "removed later", dir: "in" },
    { id: "true_C", text: "third", dir: "in" },
  ]);
  t.apply();
  t.setRows([
    { id: "true_A", text: "first", dir: "in" },
    { id: "true_X", text: NOTICE, dir: "in" },
    { id: "true_C", text: "third", dir: "in" },
  ]);
  t.apply();
  t.mature();
  t.apply();
  check("disable: recovered while on", t.recoveredText().length, 1);
  t.settings.deleted.enabled = false;
  t.apply();
  check("disable: no errors", t.errors, []);
  check("disable: block removed", t.recoveredText(), []);
  check("disable: counter cleared", t.stats().restored, 0);
}

/* 12. Switching chat and coming back must not cost a recovered message.

   The log comes back unmounted: the rows are new elements, the watcher never
   reported them as changed, and the first pass may only render part of the
   conversation — so the neighbours the record was written with are not the
   neighbours the row has now. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "true_X", text: "secrets", dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "shared", text: NOTICE, dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  t.mature();
  t.apply();
  check("chat switch: recovered first", t.recoveredText().length, 1);

  /* Another conversation, whose rows must not disturb the record. */
  t.setRows([
    { id: "true_P", text: "hello", dir: "in" },
    { id: "true_Q", text: "world", dir: "in" },
  ]);
  t.apply();
  t.apply();

  /* Back, but the log has not finished mounting: the row below the notice is
     not there yet, so its neighbours no longer match the record. */
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "shared", text: NOTICE, dir: "in" },
  ]);
  t.apply();
  check("chat switch: block back on a partial log", t.recoveredText().length, 1);

  /* The rest of the conversation arrives behind it. */
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "shared", text: NOTICE, dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  check("chat switch: no errors", t.errors, []);
  check("chat switch: block still there", t.recoveredText().length, 1);
}

/* 13. A row that has not painted yet must not cost the record.

   Rebuilding the log passes through rows whose text React has not rendered.
   Reading those as "the original message is visible again" is what destroyed
   the record and made the recovery unrecoverable for the rest of the session. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "true_X", text: "secrets", dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "shared", text: NOTICE, dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  t.mature();
  t.apply();
  check("empty render: recovered first", t.recoveredText().length, 1);

  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "shared", text: "", dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  check("empty render: no errors", t.errors, []);

  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "shared", text: NOTICE, dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();
  check("empty render: block is back", t.recoveredText().length, 1);
  check("empty render: still counted", t.stats().restored, 1);
}

/* 14. A reused message id must not restore across conversations.

   The key path used to return before the chat gate, so an id that WhatsApp
   recycled in another chat recovered the old message there. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "one", dir: "in" },
    { id: "true_X", text: "secret", dir: "in" },
    { id: "true_C", text: "three", dir: "in" },
  ]);
  t.apply();

  t.setChatTitle("Other Chat");
  t.setRows([{ id: "true_X", text: NOTICE, dir: "in" }]);
  t.apply();
  t.mature();
  t.apply();

  check("key path: no cross-chat recovery", t.recoveredText(), []);
  check("key path: wrong chat counted", t.stats().wrongChatRefused, 1);
  check("key path: no errors", t.errors, []);
}

/* 15. Ordinary text that mentions reporting is not a Meta takedown. */
{
  const t = load();
  t.setRows([
    { id: "true_M", text: "I reported the bug yesterday", dir: "in" },
    { id: "true_N", text: "and deleted the old log", dir: "in" },
  ]);
  t.apply();
  t.apply();
  check("report wording: cached", t.stats().cached, 2);
  check("report wording: not moderation", t.stats().moderationSkipped, 0);
  check("report wording: no errors", t.errors, []);
}

/* 16. Disabling through the registry (not a direct apply call) must clean up. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "first", dir: "in" },
    { id: "true_X", text: "removed later", dir: "in" },
    { id: "true_C", text: "third", dir: "in" },
  ]);
  t.apply();
  t.setRows([
    { id: "true_A", text: "first", dir: "in" },
    { id: "true_X", text: NOTICE, dir: "in" },
    { id: "true_C", text: "third", dir: "in" },
  ]);
  t.apply();
  t.mature();
  t.apply();
  check("registry disable: recovered first", t.recoveredText().length, 1);

  t.settings.deleted.enabled = false;
  t.NS.features.applyAll(t.settings);
  check("registry disable: block removed", t.recoveredText(), []);
  check("registry disable: no errors", t.errors, []);
}

/* 17. A real message ending in a receipt word must not be truncated. */
{
  const t = load();
  t.setRows([
    { id: "true_A", text: "one", dir: "out" },
    { id: "true_X", text: "I sent", dir: "out" },
    { id: "true_C", text: "three", dir: "out" },
  ]);
  t.apply();
  t.setRows([
    { id: "true_A", text: "one", dir: "out" },
    { id: "true_X", text: NOTICE, dir: "out" },
    { id: "true_C", text: "three", dir: "out" },
  ]);
  t.apply();
  t.mature();
  t.apply();
  check("trailing receipt word: no errors", t.errors, []);
  check("trailing receipt word: recovered", t.stats().restored, 1);
  const text = t.recoveredText();
  check("trailing receipt word: text intact", text.length ? text[0].includes("I sent") : false, true);
}

console.log(failed ? `\n${failed} failing` : "\nall good");
process.exit(failed ? 1 : 0);
