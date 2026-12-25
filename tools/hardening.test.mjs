/**
 * Regression tests for the privacy hardening changes.
 *
 * Covers:
 *   - shared background validation (gradients, colours, image data URLs, dim)
 *   - content-script media fetch allowlist, no direct fallback for rejected URLs,
 *     same-origin direct fallback validation and the 32 MB cap
 *   - service-worker media proxy final-URL/protocol checks, body cancellation and
 *     size caps
 *   - popup import sanitization, media cache stats/clear and session-cache cleanup
 *
 *   node tools/hardening.test.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");

let failed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(
    `${ok ? "pass" : "FAIL"}  ${name.padEnd(52)} ${
      ok ? JSON.stringify(got) : `${JSON.stringify(got)} (want ${JSON.stringify(want)})`
    }`
  );
};

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const b64 = (text) => Buffer.from(text, "binary").toString("base64");

function loadShared() {
  const sandbox = { console };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(read("src/shared/defaults.js"), ctx, { filename: "src/shared/defaults.js" });
  return sandbox.WAT_SHARED;
}

/* ---- shared validation --------------------------------------------------- */

{
  const S = loadShared();

  check(
    "gradient: linear accepted",
    S.sanitizeGradient("linear-gradient(160deg, #0f2027, #2c5364)"),
    "linear-gradient(160deg, #0f2027, #2c5364)"
  );
  check(
    "gradient: radial/conic accepted",
    Boolean(
      S.sanitizeGradient("radial-gradient(circle at top, rgba(0,0,0,.4), #000)") &&
        S.sanitizeGradient("conic-gradient(from 45deg, #fff, #000)")
    ),
    true
  );
  check(
    "gradient: color-mix accepted",
    S.sanitizeGradient("linear-gradient(red, color-mix(in srgb, #fff 50%, #000))"),
    "linear-gradient(red, color-mix(in srgb, #fff 50%, #000))"
  );
  check("gradient: url() rejected", S.sanitizeGradient("linear-gradient(red, url(https://x))"), null);
  check(
    "gradient: image-set() rejected",
    S.sanitizeGradient("linear-gradient(red, image-set('x' 1x))"),
    null
  );
  check("gradient: var() rejected", S.sanitizeGradient("linear-gradient(var(--x), #000)"), null);
  check(
    "gradient: declaration break rejected",
    S.sanitizeGradient("linear-gradient(red, #000); background: url(x)"),
    null
  );
  check(
    "gradient: comment rejected",
    S.sanitizeGradient("linear-gradient(red, #000/*x*/)"),
    null
  );
  check(
    "gradient: control char rejected",
    S.sanitizeGradient("linear-gradient(red,\n#000)"),
    null
  );
  check("gradient: empty rejected", S.sanitizeGradient("   "), null);
  check("gradient: non-gradient function rejected", S.sanitizeGradient("url(https://x)"), null);

  check("color: lowercase hex accepted", S.sanitizeColor(" #AABBCC "), "#aabbcc");
  check("color: short hex rejected", S.sanitizeColor("#abc"), null);
  check("color: named color rejected", S.sanitizeColor("red"), null);
  check("color: rgb() rejected", S.sanitizeColor("rgb(1,2,3)"), null);

  check(
    "palette custom: colours validated with defaults",
    S.sanitizePaletteCustom({
      bg: "#ABCDEF",
      surface: "red",
      text: "#000000",
      accent: "#FF0000; background: url(x)",
      bubbleOut: "#7a1f1f",
      bubbleIn: 42,
    }),
    {
      bg: "#abcdef",
      surface: "#0d0d0d",
      text: "#000000",
      accent: "#25d366",
      bubbleOut: "#7a1f1f",
      bubbleIn: "#0d0d0d",
    }
  );
  check(
    "palette custom: malformed input uses defaults",
    S.sanitizePaletteCustom(null),
    S.clone(S.DEFAULTS.dark.custom)
  );

  const png = "data:image/png;base64,iVBORw0KGgo=";
  check("image: raster base64 accepted", S.sanitizeImageDataUrl(png), png);
  check("image: svg rejected", S.sanitizeImageDataUrl("data:image/svg+xml;base64,PHN2Zz4="), null);
  check("image: remote URL rejected", S.sanitizeImageDataUrl("https://x/y.png"), null);
  check("image: malformed base64 rejected", S.sanitizeImageDataUrl("data:image/png;base64,AAA"), null);
  check(
    "image: non-base64 rejected",
    S.sanitizeImageDataUrl("data:image/png,%3Cscript%3E"),
    null
  );
  check(
    "image: oversize rejected",
    S.sanitizeImageDataUrl("data:image/png;base64," + "A".repeat(4_000_000)),
    null
  );

  check("dim: negative clamped", S.clampDim(-1), 0);
  check("dim: high clamped", S.clampDim(2.5), 0.8);
  check("dim: numeric string accepted", S.clampDim("0.2"), 0.2);
  check("dim: invalid falls back", S.clampDim("nope", 0.35), 0.35);

  check(
    "background item: normalized",
    S.sanitizeBackgroundItem({
      id: "g1",
      key: "chat-a",
      label: "",
      type: "gradient",
      value: " linear-gradient(#000, #111) ",
      fit: "weird",
      at: -5,
    }),
    {
      id: "g1",
      key: "chat-a",
      label: "chat-a",
      type: "gradient",
      value: "linear-gradient(#000, #111)",
      fit: "cover",
      position: "center",
      blur: 0,
      brightness: 1,
      contrast: 1,
      saturate: 1,
      grayscale: 0,
      sharpen: 0,
      at: 0,
    }
  );
  check(
    "background item: fit/position/effects sanitized",
    (() => {
      const cl = S.sanitizeBackgroundItem({
        id: "g3",
        key: "chat-b",
        type: "image",
        value: "",
        fit: "tile",
        position: "bottom right",
        blur: 12.3,
        brightness: 9,
        contrast: 0.1,
        saturate: 1.75,
        grayscale: 0.4,
        sharpen: 0.25,
        at: 1,
      });
      return [
        cl.fit,
        cl.position,
        cl.blur,
        cl.brightness,
        cl.contrast,
        cl.saturate,
        cl.grayscale,
        cl.sharpen,
      ];
    })(),
    ["tile", "bottom right", 12.5, 1.5, 0.5, 1.75, 0.4, 0.25]
  );
  check(
    "background item: unknown fit/position/effects fall back",
    (() => {
      const cl = S.sanitizeBackgroundItem({
        id: "g4",
        key: "chat-c",
        type: "image",
        value: "",
        fit: "cover; background: url(evil)",
        position: "centre",
        blur: "nope",
        brightness: null,
        contrast: undefined,
        saturate: "abc",
        grayscale: -3,
        sharpen: 4,
      });
      return [cl.fit, cl.position, cl.blur, cl.brightness, cl.contrast, cl.saturate, cl.grayscale, cl.sharpen];
    })(),
    ["cover", "center", 0, 1, 1, 1, 0, 1]
  );
  check(
    "background item: bad id rejected",
    S.sanitizeBackgroundItem({ id: "../x", key: "a", type: "color", value: "#000000" }),
    null
  );
  check(
    "background item: unsafe gradient rejected",
    S.sanitizeBackgroundItem({
      id: "g2",
      key: "a",
      type: "gradient",
      value: "linear-gradient(red, url(https://evil.example/x))",
    }),
    null
  );

  const cleaned = S.sanitizeBackgrounds({
    enabled: true,
    dim: 5,
    items: [
      { id: "a", key: "one", type: "color", value: "#ABCDEF", fit: "contain", at: 1 },
      { id: "a", key: "dup", type: "color", value: "#000000", fit: "cover", at: 2 },
      { id: "b", key: "two", type: "gradient", value: "linear-gradient(red, url(x))" },
      { id: "c", key: "three", type: "image", value: "", fit: "contain", at: 3 },
      { id: "d", key: "four", type: "none", value: "not-a-color" },
    ],
  });
  check("backgrounds: dim clamped", cleaned.dim, 0.8);
  check(
    "backgrounds: invalid/dedup filtered",
    cleaned.items.map((i) => [i.id, i.value, i.fit]),
    [
      ["a", "#abcdef", "contain"],
      ["c", "", "contain"],
    ]
  );
  check(
    "backgrounds: malformed input uses defaults",
    S.sanitizeBackgrounds(null),
    S.clone(S.DEFAULTS.backgrounds)
  );

  const defBg = S.sanitizeDefaultBackground({
    id: "evil",
    key: "some-chat",
    label: "",
    type: "color",
    value: "#ABCDEF",
  });
  check("default background: fixed identity/normalized", defBg, {
    id: "default",
    key: "__default__",
    label: "Default",
    type: "color",
    value: "#abcdef",
    fit: "cover",
    position: "center",
    blur: 0,
    brightness: 1,
    contrast: 1,
    saturate: 1,
    grayscale: 0,
    sharpen: 0,
    at: 0,
  });
  check(
    "default background: unsafe content rejected",
    S.sanitizeDefaultBackground({
      type: "gradient",
      value: "linear-gradient(red, url(https://evil.example/x))",
    }),
    null
  );
  const withDefault = S.sanitizeBackgrounds({
    enabled: true,
    default: { type: "color", key: "ignored", value: "#112233" },
    items: [
      { id: "default", key: "__default__", type: "color", value: "#000000" },
      { id: "dup-key", key: "__default__", type: "color", value: "#000000" },
      { id: "c1", key: "123@c.us", type: "color", value: "#000000" },
    ],
  });
  check(
    "backgrounds: global default kept out of item list",
    withDefault.items.map((i) => i.id),
    ["c1"]
  );
  check(
    "backgrounds: global default normalized",
    [withDefault.default.id, withDefault.default.key, withDefault.default.value],
    ["default", "__default__", "#112233"]
  );

  check(
    "media: limits sanitized/bounded",
    S.sanitizeMedia({
      maxFiles: 0,
      maxBytes: 1,
      maxAgeDays: 99999,
      clearOnStartup: "yes",
    }),
    {
      maxFiles: 1,
      maxBytes: 1024 * 1024,
      maxAgeDays: 3650,
      clearOnStartup: false,
    }
  );
  check(
    "media: numeric strings and booleans accepted",
    S.sanitizeMedia({
      maxFiles: "7",
      maxBytes: String(50 * 1024 * 1024),
      maxAgeDays: "0",
      clearOnStartup: true,
    }),
    {
      maxFiles: 7,
      maxBytes: 50 * 1024 * 1024,
      maxAgeDays: 0,
      clearOnStartup: true,
    }
  );
  check(
    "ui: privacy/density settings sanitized",
    S.sanitizeUi({
      privacyMode: true,
      autoBlurOnBlur: true,
      fontSize: 18,
      messageSpacing: 99,
      bubbleWidth: 70,
      compactList: "yes",
    }),
    {
      compactList: false,
      widePanel: false,
      hideReadReceipts: false,
      blurMedia: false,
      blurChatList: false,
      privacyMode: true,
      autoBlurOnBlur: true,
      hideAvatars: false,
      fontSize: 18,
      messageSpacing: 16,
      bubbleWidth: 70,
    }
  );
  check(
    "ui: out-of-range values fall back",
    (() => {
      const ui = S.sanitizeUi({
        fontSize: 11,
        messageSpacing: -3,
        bubbleWidth: 20,
      });
      return [ui.fontSize, ui.messageSpacing, ui.bubbleWidth];
    })(),
    [0, 0, 0]
  );
}

/* ---- content media reader ------------------------------------------------ */

function makeRow(src) {
  const img = {
    currentSrc: src,
    src,
    naturalWidth: 800,
    naturalHeight: 600,
    classList: { contains: () => false },
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  return {
    querySelectorAll(sel) {
      if (sel.startsWith("img")) return [img];
      return [];
    },
  };
}

function loadMedia({ worker, fetchImpl } = {}) {
  const messages = [];
  const fetchCalls = [];
  const objectUrls = [];
  const revoked = [];

  const sandbox = {
    console,
    Blob: globalThis.Blob,
    Uint8Array,
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
    location: {
      href: "https://web.whatsapp.com/",
      origin: "https://web.whatsapp.com",
      protocol: "https:",
    },
    setTimeout,
    clearTimeout,
  };
  function FakeURL(...args) {
    return new URL(...args);
  }
  FakeURL.prototype = URL.prototype;
  FakeURL.createObjectURL = (blob) => {
    const url = `blob:https://web.whatsapp.com/obj-${objectUrls.length}`;
    objectUrls.push({ url, blob });
    return url;
  };
  FakeURL.revokeObjectURL = (url) => revoked.push(url);
  sandbox.URL = FakeURL;
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.WAT = { log() {}, warn() {}, debugEnabled: false };
  sandbox.chrome = {
    runtime: {
      async sendMessage(msg) {
        messages.push(msg);
        if (worker) return await worker(msg);
        return null;
      },
    },
  };
  sandbox.fetch = async (url, options) => {
    fetchCalls.push({ url, options });
    if (fetchImpl) return await fetchImpl(url, options);
    throw new Error("unexpected fetch");
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(read("src/shared/defaults.js"), ctx, { filename: "src/shared/defaults.js" });
  vm.runInContext(read("src/content/core/media-cache.js"), ctx, {
    filename: "src/content/core/media-cache.js",
  });
  return { NS: sandbox.WAT, messages, fetchCalls, objectUrls, revoked };
}

function responseHeaders(map = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(map)) lower[k.toLowerCase()] = v;
  return { get: (name) => (name.toLowerCase() in lower ? lower[name.toLowerCase()] : null) };
}

function streamResponse(bytes, extra = {}) {
  const state = { cancelCalled: false, readCalled: false, done: false };
  return {
    state,
    res: {
      ok: true,
      status: 200,
      type: "cors",
      url: "https://web.whatsapp.com/media/x.png",
      headers: responseHeaders({ "content-type": "image/png" }),
      body: {
        getReader() {
          return {
            async read() {
              state.readCalled = true;
              if (state.done) return { done: true };
              state.done = true;
              return { done: false, value: bytes };
            },
            async cancel() {
              state.cancelCalled = true;
            },
          };
        },
        cancel() {
          state.cancelCalled = true;
          return Promise.resolve();
        },
      },
      ...extra,
    },
  };
}

const captureSettings = { deleted: { cacheMedia: true }, media: { maxFiles: 100, maxBytes: 100 * 1024 * 1024 } };

{
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-has") return { ok: true, found: false };
      if (msg.type === "wat-media-put") return { ok: true };
      return { ok: false, error: "unexpected" };
    },
  });
  const got = await t.NS.media.capture("k1", makeRow("https://evil.example/x.png"), captureSettings);
  check("media: non-allowlisted host rejected", got, null);
  check("media: no direct or proxy fetch for evil host", [t.fetchCalls.length, t.messages.some((m) => m.type === "wat-fetch-media")], [0, false]);
  check("media: blocked diagnostic counted", t.NS.media.diag().blocked, 1);
}

{
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-has") return { ok: true, found: false };
      return { ok: false, error: "unexpected" };
    },
  });
  const http = await t.NS.media.capture("k2", makeRow("http://web.whatsapp.com/x.png"), captureSettings);
  const lookalike = await t.NS.media.capture(
    "k3",
    makeRow("https://web.whatsapp.com.evil.example/x.png"),
    captureSettings
  );
  const blob = await t.NS.media.capture(
    "k4",
    makeRow("blob:https://evil.example/abc"),
    captureSettings
  );
  check("media: http / lookalike / foreign blob rejected", [http, lookalike, blob], [null, null, null]);
  check("media: rejected schemes make no fetch", [t.fetchCalls.length, t.messages.some((m) => m.type === "wat-fetch-media")], [0, false]);
}

{
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-has") return { ok: true, found: false };
      if (msg.type === "wat-fetch-media") {
        return { ok: true, data: b64("hello"), mime: "image/png" };
      }
      if (msg.type === "wat-media-put") return { ok: true };
      return { ok: false, error: "unexpected" };
    },
  });
  const got = await t.NS.media.capture(
    "k5",
    makeRow("https://mmg.whatsapp.net/v/t1.png"),
    captureSettings
  );
  check("media: allowlisted CDN proxied", Boolean(got && got.ok && got.rec.key === "k5"), true);
  check(
    "media: proxy got the exact CDN URL",
    t.messages.find((m) => m.type === "wat-fetch-media").url,
    "https://mmg.whatsapp.net/v/t1.png"
  );
  check("media: CDN never fetched directly", t.fetchCalls.length, 0);
}

{
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-has") return { ok: true, found: false };
      if (msg.type === "wat-fetch-media") return { ok: false, error: "denied" };
      return { ok: true };
    },
  });
  const got = await t.NS.media.capture(
    "k6",
    makeRow("https://web.whatsapp.com/media/x.png"),
    captureSettings
  );
  check("media: worker denial blocks page fallback", got, null);
  check("media: worker denial causes no direct fetch", t.fetchCalls.length, 0);
  check("media: denial counted blocked", t.NS.media.diag().blocked, 1);
}

{
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-has") return { ok: true, found: false };
      if (msg.type === "wat-fetch-media") return { ok: false, error: "proxy-fail" };
      return { ok: true };
    },
  });
  const got = await t.NS.media.capture(
    "k7",
    makeRow("https://mmg.whatsapp.net/x.png"),
    captureSettings
  );
  check("media: CDN proxy failure does not direct-fetch", [got, t.fetchCalls.length], [null, 0]);
}

{
  const pending = streamResponse(new TextEncoder().encode("imgdata"));
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-has") return { ok: true, found: false };
      if (msg.type === "wat-fetch-media") return { ok: false, error: "proxy-fail" };
      return { ok: true };
    },
    fetchImpl: async () => pending.res,
  });
  const got = await t.NS.media.capture(
    "k8",
    makeRow("https://web.whatsapp.com/media/x.png"),
    captureSettings
  );
  check("media: page-origin direct fallback succeeds", Boolean(got && got.ok), true);
  check("media: direct fallback used once", t.fetchCalls.length, 1);
}

{
  let canceled = false;
  let readerUsed = false;
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-has") return { ok: true, found: false };
      if (msg.type === "wat-fetch-media") return { ok: false, error: "proxy-fail" };
      return { ok: true };
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      url: "https://evil.example/redirected.png",
      headers: responseHeaders({ "content-type": "image/png" }),
      body: {
        cancel() {
          canceled = true;
          return Promise.resolve();
        },
        getReader() {
          readerUsed = true;
          throw new Error("must not read body");
        },
      },
    }),
  });
  const got = await t.NS.media.capture(
    "k9",
    makeRow("https://web.whatsapp.com/media/x.png"),
    captureSettings
  );
  check("media: redirected direct fetch rejected", got, null);
  check("media: rejected direct body canceled", [canceled, readerUsed], [true, false]);
  check("media: redirected direct fetch counted blocked", t.NS.media.diag().blocked, 1);
}

{
  let canceled = false;
  let readerUsed = false;
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-has") return { ok: true, found: false };
      if (msg.type === "wat-fetch-media") return { ok: false, error: "proxy-fail" };
      return { ok: true };
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      url: "https://web.whatsapp.com/media/huge.png",
      headers: responseHeaders({ "content-length": String(32 * 1024 * 1024 + 1) }),
      body: {
        cancel() {
          canceled = true;
          return Promise.resolve();
        },
        getReader() {
          readerUsed = true;
          throw new Error("must not read body");
        },
      },
    }),
  });
  const got = await t.NS.media.capture(
    "k10",
    makeRow("https://web.whatsapp.com/media/huge.png"),
    captureSettings
  );
  check("media: oversized direct response rejected", got, null);
  check("media: oversized direct body canceled", [canceled, readerUsed], [true, false]);
}

{
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-has") return { ok: true, found: false };
      if (msg.type === "wat-fetch-media") return { ok: false, error: "too-large" };
      return { ok: true };
    },
  });
  const got = await t.NS.media.capture(
    "k11",
    makeRow("https://web.whatsapp.com/media/huge.png"),
    captureSettings
  );
  check("media: worker too-large blocks direct fallback", [got, t.fetchCalls.length], [null, 0]);
}

{
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-has") return { ok: true, found: false };
      if (msg.type === "wat-media-put") return { ok: true };
      return { ok: false, error: "unexpected" };
    },
  });
  const got = await t.NS.media.capture(
    "k12",
    makeRow("data:image/png;base64,aGVsbG8="),
    captureSettings
  );
  check("media: data URL still accepted", Boolean(got && got.ok), true);
  check("media: data URL made no fetch", t.fetchCalls.length, 0);
}

{
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-stats") return { ok: true, count: 3, bytes: 1234 };
      if (msg.type === "wat-media-get") {
        return {
          ok: true,
          rec: {
            key: "k",
            mime: "image/png",
            kind: "image",
            ext: "png",
            size: 3,
            at: 1,
            data: Buffer.from("abc").toString("base64"),
          },
        };
      }
      if (msg.type === "wat-media-clear") return { ok: true };
      return null;
    },
  });
  const stats = await t.NS.media.stats();
  check("media: stats passthrough", stats, { count: 3, bytes: 1234 });
  const url = await t.NS.media.urlFor("k");
  await t.NS.media.clear();
  check("media: clear revokes object URL", t.revoked.includes(url), true);
  check("media: clear removes worker DB contents", t.messages.some((m) => m.type === "wat-media-clear"), true);
}

/* ---- service worker media proxy ----------------------------------------- */

function loadWorker(fetchImpl, options = {}) {
  const fetchCalls = [];
  let onMessage = null;
  let onStartup = null;
  let stored = options.stored || {};
  const sandbox = {
    console,
    URL,
    Blob: globalThis.Blob,
    Uint8Array,
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
    setTimeout,
    clearTimeout,
  };
  if (options.indexedDB) sandbox.indexedDB = options.indexedDB;
  sandbox.self = sandbox;
  sandbox.fetch = async (url, options) => {
    fetchCalls.push({ url, options });
    return await fetchImpl(url, options);
  };
  sandbox.chrome = {
    runtime: {
      getURL: (p) => "chrome-extension://test/" + p,
      getManifest: () => ({ version: "0.5.0" }),
      onInstalled: { addListener() {} },
      onStartup: {
        addListener(cb) {
          onStartup = cb;
        },
      },
      onMessage: {
        addListener(cb) {
          onMessage = cb;
        },
      },
    },
    commands: { onCommand: { addListener() {} } },
    tabs: { create() {} },
    storage: {
      sync: {
        get: async () => stored,
        set: async (obj) => {
          stored = obj;
        },
      },
    },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(read("src/shared/defaults.js"), ctx, { filename: "src/shared/defaults.js" });
  vm.runInContext(read("src/background/service-worker.js"), ctx, {
    filename: "src/background/service-worker.js",
  });
  const request = (message) =>
    new Promise((resolve) => {
      const asyncReply = onMessage(message, {}, resolve);
      if (!asyncReply) resolve({ ok: false, error: "sync-no-reply" });
    });
  return {
    request,
    fetchCalls,
    setStored: (next) => {
      stored = next;
    },
    startup: () => {
      if (onStartup) onStartup();
    },
  };
}

{
  const w = loadWorker(async () => {
    throw new Error("must not fetch");
  });
  const http = await w.request({ type: "wat-fetch-media", url: "http://web.whatsapp.com/x" });
  const evil = await w.request({ type: "wat-fetch-media", url: "https://evil.example/x" });
  const lookalike = await w.request({
    type: "wat-fetch-media",
    url: "https://whatsapp.net.evil.example/x",
  });
  check("worker: disallowed inputs denied", [http, evil, lookalike], [
    { ok: false, error: "denied" },
    { ok: false, error: "denied" },
    { ok: false, error: "denied" },
  ]);
  check("worker: disallowed inputs never fetched", w.fetchCalls.length, 0);
}

{
  let canceled = false;
  const w = loadWorker(async () => ({
    ok: true,
    status: 200,
    type: "cors",
    url: "https://evil.example/redirected",
    headers: responseHeaders({ "content-type": "image/png" }),
    body: {
      cancel() {
        canceled = true;
        return Promise.resolve();
      },
      getReader() {
        throw new Error("must not read body");
      },
    },
  }));
  const res = await w.request({
    type: "wat-fetch-media",
    url: "https://web.whatsapp.com/redirect",
  });
  check("worker: redirect to evil host denied", res, { ok: false, error: "denied" });
  check("worker: rejected redirect body canceled", canceled, true);
}

{
  let canceled = false;
  const w = loadWorker(async () => ({
    ok: true,
    status: 200,
    type: "cors",
    url: "http://web.whatsapp.com/downgraded",
    headers: responseHeaders({ "content-type": "image/png" }),
    body: {
      cancel() {
        canceled = true;
        return Promise.resolve();
      },
    },
  }));
  const res = await w.request({
    type: "wat-fetch-media",
    url: "https://web.whatsapp.com/redirect",
  });
  check("worker: final http protocol denied", res, { ok: false, error: "denied" });
  check("worker: protocol rejection body canceled", canceled, true);
}

{
  let canceled = false;
  const w = loadWorker(async () => ({
    ok: false,
    status: 0,
    type: "opaque",
    url: "",
    headers: responseHeaders(),
    body: {
      cancel() {
        canceled = true;
        return Promise.resolve();
      },
    },
  }));
  const res = await w.request({
    type: "wat-fetch-media",
    url: "https://web.whatsapp.com/opaque",
  });
  check("worker: opaque response denied", res, { ok: false, error: "denied" });
  check("worker: opaque body canceled", canceled, true);
}

{
  let canceled = false;
  const w = loadWorker(async () => ({
    ok: true,
    status: 200,
    type: "cors",
    url: "https://web.whatsapp.com/huge",
    headers: responseHeaders({ "content-length": String(32 * 1024 * 1024 + 1) }),
    body: {
      cancel() {
        canceled = true;
        return Promise.resolve();
      },
    },
  }));
  const res = await w.request({
    type: "wat-fetch-media",
    url: "https://web.whatsapp.com/huge",
  });
  check("worker: declared oversize rejected", res, { ok: false, error: "too-large" });
  check("worker: declared oversize body canceled", canceled, true);
}

{
  let cancelCalled = false;
  const chunk = new Uint8Array(1024 * 1024);
  let reads = 0;
  const w = loadWorker(async () => ({
    ok: true,
    status: 200,
    type: "cors",
    url: "https://mmg.whatsapp.net/huge",
    headers: responseHeaders({ "content-type": "video/mp4" }),
    body: {
      getReader() {
        return {
          async read() {
            reads++;
            return { done: false, value: chunk };
          },
          async cancel() {
            cancelCalled = true;
          },
        };
      },
    },
  }));
  const res = await w.request({
    type: "wat-fetch-media",
    url: "https://mmg.whatsapp.net/huge",
  });
  check("worker: streamed oversize rejected", res, { ok: false, error: "too-large" });
  check("worker: streamed oversize stopped at cap", [cancelCalled, reads <= 34], [true, true]);
}

{
  const w = loadWorker(async () => streamResponse(new TextEncoder().encode("abc")).res);
  const res = await w.request({
    type: "wat-fetch-media",
    url: "https://mmg.whatsapp.net/ok",
  });
  check("worker: streamed response proxied", res, {
    ok: true,
    data: Buffer.from("abc").toString("base64"),
    mime: "image/png",
  });
}

{
  const w = loadWorker(async () => ({
    ok: true,
    status: 200,
    type: "cors",
    url: "https://web.whatsapp.com/arraybuffer",
    headers: responseHeaders({ "content-type": "text/plain; charset=utf-8" }),
    async arrayBuffer() {
      return new TextEncoder().encode("hi").buffer;
    },
  }));
  const res = await w.request({
    type: "wat-fetch-media",
    url: "https://web.whatsapp.com/arraybuffer",
  });
  check("worker: arrayBuffer fallback proxied", res, {
    ok: true,
    data: Buffer.from("hi").toString("base64"),
    mime: "text/plain",
  });
}

/* ---- popup import / stats / clear / session cleanup --------------------- */

function fakeEl(tag) {
  return {
    tagName: String(tag).toUpperCase(),
    textContent: "",
    innerHTML: "",
    className: "",
    title: "",
    value: "",
    checked: false,
    hidden: false,
    disabled: false,
    style: {},
    dataset: {},
    children: [],
    listeners: {},
    classList: {
      _set: new Set(),
      add(...names) {
        for (const name of names) this._set.add(name);
      },
      remove(...names) {
        for (const name of names) this._set.delete(name);
      },
      contains(name) {
        return this._set.has(name);
      },
      toggle(name) {
        if (this._set.has(name)) this._set.delete(name);
        else this._set.add(name);
      },
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    appendChild(node) {
      this.children.push(node);
      return node;
    },
    addEventListener(type, fn) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(fn);
    },
    removeEventListener() {},
    setAttribute() {},
    getAttribute() {
      return null;
    },
    remove() {},
    click() {
      this.clicks = (this.clicks || 0) + 1;
    },
    focus() {
      this.focused = true;
    },
    scrollIntoView() {
      this.scrolled = true;
    },
    select() {},
  };
}

function popupSandbox({
  controls = [],
  extraScripts = [],
  initialStored = {},
  search = "",
  tabResponder = null,
} = {}) {
  const els = new Map();
  const getEl = (sel) => {
    if (!els.has(sel)) els.set(sel, fakeEl(sel));
    return els.get(sel);
  };
  const syncWrites = [];
  const localWrites = [];
  const localRemoved = [];
  const sessionRemoved = [];
  const runtimeMessages = [];
  const tabMessages = [];
  const windowCalls = [];
  const documentElement = fakeEl("html");
  let tabs = [];
  let stored = initialStored;
  let mediaStats = { ok: true, count: 2, bytes: 2048 };

  const sandbox = {
    console,
    Blob: globalThis.Blob,
    URL,
    URLSearchParams,
    location: { search },
    setTimeout,
    clearTimeout,
    navigator: { clipboard: { writeText: async () => {} } },
    document: {
      documentElement,
      querySelector: getEl,
      querySelectorAll: (sel) => {
        if (sel === "[data-setting]") return controls;
        return [];
      },
      createElement: (tag) => fakeEl(tag),
      createTextNode: (text) => Object.assign(fakeEl("#text"), { textContent: text }),
      body: fakeEl("body"),
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.WAT_I18N = {
    localizePage() {},
    t(key, fallback, substitutions) {
      let out = fallback === undefined || fallback === null ? key : fallback;
      if (substitutions !== undefined && substitutions !== null) {
        const args = Array.isArray(substitutions) ? substitutions : [substitutions];
        out = out.replace(/\$(\d+)/g, (m, n) =>
          args[Number(n) - 1] === undefined ? m : String(args[Number(n) - 1])
        );
      }
      return out;
    },
  };
  sandbox.populateControls = () => {};
  sandbox.updateDependentVisibility = () => {};
  sandbox.chrome = {
    tabs: {
      query: async () => tabs,
      sendMessage: async (tabId, msg) => {
        tabMessages.push({ tabId, msg });
        if (tabResponder) return tabResponder(msg);
        return msg.type === "media-clear" ? { ok: true } : null;
      },
    },
    runtime: {
      getManifest: () => ({ version: "0.5.0" }),
      getURL: (path) => `chrome-extension://testext/${path}`,
      sendMessage: async (msg) => {
        runtimeMessages.push(msg);
        if (msg.type === "wat-media-stats") return mediaStats;
        if (msg.type === "wat-media-clear") return { ok: true };
        if (msg.type === "wat-media-prune") return { ok: true };
        return null;
      },
    },
    windows: {
      create: async (opts) => {
        windowCalls.push(opts);
        return { id: 1 };
      },
    },
    storage: {
      sync: {
        get: async () => stored,
        set: async (obj) => {
          syncWrites.push(obj);
          stored = obj;
        },
        remove: async () => {},
      },
      local: {
        get: async () => ({}),
        set: async (obj) => localWrites.push(obj),
        remove: async (key) => localRemoved.push(key),
      },
      session: {
        remove: async (key) => sessionRemoved.push(key),
        clear: async () => {},
      },
      onChanged: { addListener() {} },
    },
  };

  const ctx = vm.createContext(sandbox);
  const files = [
    "src/shared/defaults.js",
    "src/popup/core.js",
    "src/popup/deleted.js",
    "src/popup/backgrounds.js",
    "src/popup/advanced.js",
    ...extraScripts,
  ];
  for (const f of files) {
    vm.runInContext(read(f), ctx, { filename: f });
  }
  return {
    ctx,
    els,
    documentElement,
    syncWrites,
    localWrites,
    localRemoved,
    sessionRemoved,
    runtimeMessages,
    tabMessages,
    windowCalls,
    setTabs: (next) => {
      tabs = next;
    },
    setMediaStats: (next) => {
      mediaStats = next;
    },
    getStored: () => stored,
    getEl,
  };
}

{
  const p = popupSandbox();
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const svg = "data:image/svg+xml;base64,PHN2Zz4=";
  const backup = {
    settings: {
      deleted: { persistInSession: false, cacheMedia: true },
      backgrounds: {
        enabled: true,
        dim: 5,
        items: [
          {
            id: "g1",
            key: "chat-a",
            label: "Grad",
            type: "gradient",
            value: "linear-gradient(160deg, #0f2027, #2c5364)",
            fit: "contain",
            at: 12,
          },
          {
            id: "bad-grad",
            key: "chat-b",
            type: "gradient",
            value: "linear-gradient(red, url(https://evil.example/x))",
          },
          {
            id: "c1",
            key: "chat-c",
            label: "",
            type: "color",
            value: "#AABBCC",
            fit: "weird",
            at: -9,
          },
          {
            id: "g1",
            key: "dup",
            type: "gradient",
            value: "linear-gradient(#000, #111)",
          },
          { id: "img1", key: "chat-d", type: "image", value: "", fit: "cover", at: 15 },
          { id: "img2", key: "chat-e", type: "image", value: "", fit: "cover", at: 16 },
          { id: "badid/../x", key: "chat-f", type: "color", value: "#ffffff" },
        ],
      },
    },
    images: {
      img1: png,
      img2: svg,
      "../../etc": png,
    },
  };
  const importSettings = vm.runInContext("importSettings", p.ctx);
  await importSettings({ text: async () => JSON.stringify(backup) });

  const written = p.syncWrites.at(-1).settings;
  check("popup import: dim clamped", written.backgrounds.dim, 0.8);
  check(
    "popup import: backgrounds filtered and normalized",
    written.backgrounds.items.map((i) => [i.id, i.value, i.fit, i.label, i.at]),
    [
      [
        "g1",
        "linear-gradient(160deg, #0f2027, #2c5364)",
        "contain",
        "Grad",
        12,
      ],
      ["c1", "#aabbcc", "cover", "chat-c", 0],
      ["img1", "", "cover", "chat-d", 15],
      ["img2", "", "cover", "chat-e", 16],
    ]
  );
  check(
    "popup import: unsafe gradient dropped",
    JSON.stringify(written).includes("evil.example"),
    false
  );
  check(
    "popup import: only safe image data URL written",
    p.localWrites,
    [{ "watBg:img1": png }]
  );
  check(
    "popup import: persist off removes session cache",
    p.sessionRemoved.includes("watDeletedCache"),
    true
  );

  const refreshMediaStats = vm.runInContext("refreshMediaStats", p.ctx);
  await refreshMediaStats();
  check(
    "popup media: stats count and size shown",
    p.getEl("#media-stats").textContent,
    "Media cache: 2 files · 2 KB"
  );

  const clearMediaCache = vm.runInContext("clearMediaCache", p.ctx);
  p.runtimeMessages.length = 0;
  await clearMediaCache();
  check(
    "popup media: clear falls back to worker without a tab",
    p.runtimeMessages.map((m) => m.type),
    ["wat-media-clear", "wat-media-stats"]
  );
  check(
    "popup media: clear confirmation shown",
    p.getEl("#deleted-note").textContent,
    "Media cache cleared."
  );

  p.setTabs([{ id: 7 }]);
  p.runtimeMessages.length = 0;
  p.tabMessages.length = 0;
  await clearMediaCache();
  check(
    "popup media: clear reaches content script when tab exists",
    [p.tabMessages.map((m) => m.msg.type), p.runtimeMessages.map((m) => m.type)],
    [["media-clear"], ["wat-media-stats"]]
  );

  const clearDeletedCache = vm.runInContext("clearDeletedCache", p.ctx);
  p.runtimeMessages.length = 0;
  p.tabMessages.length = 0;
  await clearDeletedCache();
  check(
    "popup text clear: separate from media cache",
    [p.tabMessages.map((m) => m.msg.type), p.runtimeMessages.map((m) => m.type)],
    [["deleted-clear", "deleted-list"], []]
  );

  p.setMediaStats({ ok: false, error: "unavailable" });
  await refreshMediaStats();
  check(
    "popup media: unavailable state shown",
    p.getEl("#media-stats").textContent,
    "Media cache unavailable."
  );
}

{
  const toggle = fakeEl("input");
  toggle.type = "checkbox";
  toggle.dataset = { setting: "deleted.persistInSession" };
  toggle.checked = true;
  const p = popupSandbox({
    controls: [toggle],
    extraScripts: ["src/popup/popup.js"],
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  toggle.checked = false;
  const handler = toggle.listeners.input && toggle.listeners.input[0];
  check("popup toggle: control listener bound", typeof handler, "function");
  await handler();
  check(
    "popup toggle: persist off removes session cache",
    p.sessionRemoved.includes("watDeletedCache"),
    true
  );
  check(
    "popup toggle: setting persisted off",
    p.getStored().settings.deleted.persistInSession,
    false
  );

  const before = p.sessionRemoved.length;
  toggle.checked = true;
  await handler();
  check(
    "popup toggle: persist on does not remove cache",
    p.sessionRemoved.length,
    before
  );
}

/* ---- chunked content transfer / read ------------------------------- */

{
  const CHUNK = 512 * 1024;
  const payload = "A".repeat(CHUNK + 75712);
  const messages = [];
  const t = loadMedia({
    worker(msg) {
      messages.push({ type: msg.type, uploadId: msg.uploadId, index: msg.index, last: msg.last, len: msg.data ? msg.data.length : 0, totalChars: msg.totalChars, totalChunks: msg.totalChunks, data: msg.data });
      if (msg.type === "wat-media-has") return { ok: true, found: false };
      if (msg.type === "wat-media-put-begin") return { ok: true };
      if (msg.type === "wat-media-put-chunk") return { ok: true, done: !!msg.last };
      return { ok: false, error: "unexpected" };
    },
  });
  const got = await t.NS.media.capture(
    "big-1",
    makeRow("data:image/png;base64," + payload),
    captureSettings
  );
  const relevant = messages.filter((m) => m.type.startsWith("wat-media-put"));
  check("media: large capture uses chunked upload", Boolean(got && got.ok), true);
  check(
    "media: chunk sequence and sizes",
    relevant.map((m) => [m.type, m.index, m.last, m.len]),
    [
      ["wat-media-put-begin", undefined, undefined, 0],
      ["wat-media-put-chunk", 0, false, 524288],
      ["wat-media-put-chunk", 1, true, 75712],
    ]
  );
  check("media: chunked upload totals", [relevant[0].totalChars, relevant[0].totalChunks], [payload.length, 2]);
  check(
    "media: chunks reassemble exactly",
    relevant[1].data + relevant[2].data === payload,
    true
  );
}

{
  const CHUNK = 512 * 1024;
  const payload = "A".repeat(CHUNK + 1024);
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-has") return { ok: true, found: false };
      if (msg.type === "wat-media-put-begin") return { ok: true };
      if (msg.type === "wat-media-put-chunk") {
        if (msg.index === 1) return { ok: false, error: "bad-chunk" };
        return { ok: true, done: false };
      }
      if (msg.type === "wat-media-put-abort") return { ok: true };
      return { ok: false, error: "unexpected" };
    },
  });
  const got = await t.NS.media.capture(
    "big-abort",
    makeRow("data:image/png;base64," + payload),
    captureSettings
  );
  check("media: failed chunk aborts capture", got, null);
  check(
    "media: failed chunk sends abort",
    t.messages.some((m) => m.type === "wat-media-put-abort"),
    true
  );
}

{
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-get") {
        return {
          ok: true,
          rec: { key: "ck", mime: "image/png", kind: "image", ext: "png", size: 5, at: 123 },
          chunked: true,
          chunkCount: 2,
        };
      }
      if (msg.type === "wat-media-get-chunk") {
        if (msg.index === 0) return { ok: true, index: 0, data: "aGVs", last: false };
        if (msg.index === 1) return { ok: true, index: 1, data: "bG8=", last: true };
        return { ok: false, error: "bad-index" };
      }
      return null;
    },
  });
  const rec = await t.NS.media.get("ck");
  const bytes = rec ? Buffer.from(await rec.blob.arrayBuffer()).toString() : null;
  check("media: chunked get reassembles blob", [rec && rec.key, rec && rec.mime, bytes], ["ck", "image/png", "hello"]);
  check(
    "media: get requests both chunks in order",
    t.messages.filter((m) => m.type === "wat-media-get-chunk").map((m) => m.index),
    [0, 1]
  );
}

{
  const t = loadMedia({
    worker(msg) {
      if (msg.type === "wat-media-stats") {
        return { ok: true, count: 1, bytes: 10, oldestAt: 1000, newestAt: 2000 };
      }
      return null;
    },
  });
  check("media: stats include oldest/newest timestamps", await t.NS.media.stats(), {
    count: 1,
    bytes: 10,
    oldestAt: 1000,
    newestAt: 2000,
  });
}

/* ---- worker chunked media store, pruning and startup ---------------- */

function createFakeIndexedDB() {
  const dbs = new Map();
  function open(name, version) {
    const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
    queueMicrotask(() => {
      let state = dbs.get(name);
      if (!state) {
        state = { version: 0, stores: new Map() };
        dbs.set(name, state);
      }
      const oldVersion = state.version;
      const needsUpgrade = Number(version) > oldVersion;
      if (needsUpgrade) state.version = Number(version);
      const db = {
        objectStoreNames: { contains: (n) => state.stores.has(n) },
        createObjectStore(n, opts = {}) {
          state.stores.set(n, { keyPath: opts.keyPath || "id", data: new Map() });
          return {};
        },
        transaction(storeNames) {
          let pending = 0;
          let completed = false;
          let oncompleteHandler = null;
          const tx = {
            error: null,
            onerror: null,
            onabort: null,
            objectStore(n) {
              const store = state.stores.get(n);
              if (!store) throw new Error("missing store " + n);
              const keyPath = store.keyPath;
              const mk = (fn) => {
                pending++;
                const r = { result: undefined, onsuccess: null, onerror: null };
                queueMicrotask(() => {
                  try {
                    r.result = fn();
                    if (r.onsuccess) r.onsuccess();
                  } catch (err) {
                    if (r.onerror) r.onerror(err);
                  } finally {
                    pending--;
                    schedule();
                  }
                });
                return r;
              };
              return {
                put(value) {
                  const copy = JSON.parse(JSON.stringify(value));
                  const key = copy[keyPath];
                  return mk(() => {
                    store.data.set(key, copy);
                    return key;
                  });
                },
                delete(key) {
                  return mk(() => {
                    store.data.delete(key);
                  });
                },
                clear() {
                  return mk(() => {
                    store.data.clear();
                  });
                },
                get(key) {
                  return mk(() => {
                    const v = store.data.get(key);
                    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
                  });
                },
                getAll() {
                  return mk(() =>
                    Array.from(store.data.values()).map((v) => JSON.parse(JSON.stringify(v)))
                  );
                },
              };
            },
          };
          const schedule = () => {
            if (completed || pending > 0) return;
            completed = true;
            queueMicrotask(() => {
              if (typeof oncompleteHandler === "function") oncompleteHandler();
            });
          };
          Object.defineProperty(tx, "oncomplete", {
            get() {
              return oncompleteHandler;
            },
            set(fn) {
              oncompleteHandler = fn;
              schedule();
            },
          });
          return tx;
        },
      };
      req.result = db;
      if (needsUpgrade && typeof req.onupgradeneeded === "function") {
        try {
          req.onupgradeneeded();
        } catch (err) {
          if (req.onerror) req.onerror(err);
          return;
        }
      }
      if (typeof req.onsuccess === "function") req.onsuccess();
    });
    return req;
  }
  return {
    indexedDB: { open },
    dump(name) {
      const st = dbs.get(name);
      const out = {};
      if (!st) return out;
      for (const [k, v] of st.stores) out[k] = Array.from(v.data.values());
      return out;
    },
  };
}

async function waitFor(fn, timeout = 400) {
  const started = Date.now();
  for (;;) {
    if (await fn()) return true;
    if (Date.now() - started > timeout) return false;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const noAgeLimits = {
  maxFiles: 100,
  maxBytes: 104857600,
  maxAgeDays: 0,
  clearOnStartup: false,
};

{
  const fake = createFakeIndexedDB();
  const w = loadWorker(async () => {
    throw new Error("must not fetch");
  }, { indexedDB: fake.indexedDB });
  const CHUNK = 512 * 1024;
  const big = "A".repeat(CHUNK + 1000);
  const now = Date.now();
  const rec = { key: "big-w", mime: "image/png", kind: "image", ext: "png", size: 400000, at: now };

  const badBegin = await w.request({
    type: "wat-media-put-begin",
    uploadId: "bad id",
    rec,
    totalChars: big.length,
    totalChunks: 2,
    limits: noAgeLimits,
  });
  check("worker media: invalid upload id rejected", badBegin, { ok: false, error: "bad-upload" });

  await w.request({
    type: "wat-media-put-begin",
    uploadId: "upload-bad",
    rec: Object.assign({}, rec, { key: "bad-order" }),
    totalChars: big.length,
    totalChunks: 2,
    limits: noAgeLimits,
  });
  const outOfOrder = await w.request({
    type: "wat-media-put-chunk",
    uploadId: "upload-bad",
    index: 1,
    last: false,
    data: "AAAA",
    limits: noAgeLimits,
  });
  const afterBad = await w.request({
    type: "wat-media-put-chunk",
    uploadId: "upload-bad",
    index: 0,
    last: false,
    data: "AAAA",
    limits: noAgeLimits,
  });
  check("worker media: out-of-order chunk rejected", outOfOrder, { ok: false, error: "bad-chunk" });
  check("worker media: failed upload cleaned up", afterBad, { ok: false, error: "bad-upload" });

  const begin = await w.request({
    type: "wat-media-put-begin",
    uploadId: "upload-good",
    rec,
    totalChars: big.length,
    totalChunks: 2,
    limits: noAgeLimits,
  });
  check("worker media: chunked begin accepted", begin, { ok: true });
  const c0 = await w.request({
    type: "wat-media-put-chunk",
    uploadId: "upload-good",
    index: 0,
    last: false,
    data: big.slice(0, CHUNK),
    limits: noAgeLimits,
  });
  const c1 = await w.request({
    type: "wat-media-put-chunk",
    uploadId: "upload-good",
    index: 1,
    last: true,
    data: big.slice(CHUNK),
    limits: noAgeLimits,
  });
  check("worker media: chunked upload completes", [c0, c1], [
    { ok: true, done: false },
    { ok: true, done: true },
  ]);
  check("worker media: chunked record listed", await w.request({ type: "wat-media-has", key: "big-w" }), {
    ok: true,
    found: true,
  });
  const meta = await w.request({ type: "wat-media-get", key: "big-w" });
  check(
    "worker media: chunked metadata returned",
    [meta.ok, meta.chunked, meta.chunkCount, meta.rec.key, "data" in meta.rec],
    [true, true, 2, "big-w", false]
  );
  const g0 = await w.request({ type: "wat-media-get-chunk", key: "big-w", index: 0 });
  const g1 = await w.request({ type: "wat-media-get-chunk", key: "big-w", index: 1 });
  check(
    "worker media: chunk reads reassemble",
    [g0.ok, g0.last, g0.data.length, g1.ok, g1.last, g1.data.length, g0.data + g1.data === big],
    [true, false, CHUNK, true, true, 1000, true]
  );
  const stats = await w.request({ type: "wat-media-stats" });
  check(
    "worker media: stats include count/size/timestamps",
    [stats.ok, stats.count, stats.bytes, stats.oldestAt, stats.newestAt],
    [true, 1, 400000, now, now]
  );

  const small = await w.request({
    type: "wat-media-put",
    rec: { key: "small-w", mime: "text/plain", kind: "file", ext: "txt", size: 2, at: now, data: "aGk=" },
    limits: noAgeLimits,
  });
  const smallGet = await w.request({ type: "wat-media-get", key: "small-w" });
  const smallChunk = await w.request({ type: "wat-media-get-chunk", key: "small-w", index: 0 });
  const tooBig = await w.request({
    type: "wat-media-put",
    rec: { key: "too-big-w", data: "A".repeat(CHUNK + 1) },
    limits: noAgeLimits,
  });
  check("worker media: legacy small put accepted", small, { ok: true });
  check(
    "worker media: legacy small get/read works",
    [smallGet.ok, smallGet.rec.data, "chunked" in smallGet, smallChunk.ok, smallChunk.data, smallChunk.last],
    [true, "aGk=", false, true, "aGk=", true]
  );
  check("worker media: oversized legacy put rejected", tooBig, { ok: false, error: "bad-rec" });
}

{
  const fake = createFakeIndexedDB();
  const w = loadWorker(async () => {
    throw new Error("must not fetch");
  }, { indexedDB: fake.indexedDB });
  const DAY = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const put = (key, at, size = 10) =>
    w.request({
      type: "wat-media-put",
      rec: { key, mime: "text/plain", kind: "file", ext: "txt", size, at, data: "aGk=" },
      limits: noAgeLimits,
    });
  await put("old", now - 10 * DAY);
  await put("mid", now - 2 * DAY);
  await put("fresh", now);
  const prunedAge = await w.request({
    type: "wat-media-prune",
    limits: { maxFiles: 100, maxBytes: 104857600, maxAgeDays: 3, clearOnStartup: false },
  });
  check("worker media: age prune succeeds", prunedAge, { ok: true });
  check(
    "worker media: expired entry removed, fresh kept",
    [
      (await w.request({ type: "wat-media-has", key: "old" })).found,
      (await w.request({ type: "wat-media-has", key: "mid" })).found,
      (await w.request({ type: "wat-media-has", key: "fresh" })).found,
    ],
    [false, true, true]
  );
  await w.request({
    type: "wat-media-prune",
    limits: { maxFiles: 1, maxBytes: 104857600, maxAgeDays: 0, clearOnStartup: false },
  });
  check(
    "worker media: count prune evicts oldest",
    [
      (await w.request({ type: "wat-media-has", key: "mid" })).found,
      (await w.request({ type: "wat-media-has", key: "fresh" })).found,
    ],
    [false, true]
  );
}

{
  const fake = createFakeIndexedDB();
  const w = loadWorker(async () => {
    throw new Error("must not fetch");
  }, { indexedDB: fake.indexedDB });
  const now = Date.now();
  const limits = { maxFiles: 100, maxBytes: 1024 * 1024, maxAgeDays: 0, clearOnStartup: false };
  await w.request({
    type: "wat-media-put",
    rec: { key: "old-big", size: 700000, at: now - 1000, data: "aGk=" },
    limits,
  });
  await w.request({
    type: "wat-media-put",
    rec: { key: "new-big", size: 700000, at: now, data: "aGk=" },
    limits,
  });
  const stats = await w.request({ type: "wat-media-stats" });
  check(
    "worker media: byte limit evicts oldest",
    [
      (await w.request({ type: "wat-media-has", key: "old-big" })).found,
      (await w.request({ type: "wat-media-has", key: "new-big" })).found,
      stats.count,
      stats.bytes,
    ],
    [false, true, 1, 700000]
  );
}

{
  const fake = createFakeIndexedDB();
  const w = loadWorker(async () => {
    throw new Error("must not fetch");
  }, { indexedDB: fake.indexedDB });
  const CHUNK = 512 * 1024;
  const now = Date.now();
  const big = "A".repeat(CHUNK + 10);
  await w.request({
    type: "wat-media-put-begin",
    uploadId: "chunk-prune",
    rec: { key: "chunk-old", size: 100, at: now - 1000 },
    totalChars: big.length,
    totalChunks: 2,
    limits: noAgeLimits,
  });
  await w.request({
    type: "wat-media-put-chunk",
    uploadId: "chunk-prune",
    index: 0,
    last: false,
    data: big.slice(0, CHUNK),
    limits: noAgeLimits,
  });
  await w.request({
    type: "wat-media-put-chunk",
    uploadId: "chunk-prune",
    index: 1,
    last: true,
    data: big.slice(CHUNK),
    limits: noAgeLimits,
  });
  await w.request({
    type: "wat-media-put",
    rec: { key: "newer", size: 10, at: now, data: "aGk=" },
    limits: noAgeLimits,
  });
  await w.request({
    type: "wat-media-prune",
    limits: { maxFiles: 1, maxBytes: 104857600, maxAgeDays: 0, clearOnStartup: false },
  });
  const dump = fake.dump("wat-media");
  check(
    "worker media: pruned chunk record deletes chunks",
    [dump.chunks.length, (await w.request({ type: "wat-media-has", key: "chunk-old" })).found],
    [0, false]
  );
  const missingChunk = await w.request({ type: "wat-media-get-chunk", key: "chunk-old", index: 0 });
  check("worker media: pruned chunk unreadable", missingChunk, { ok: false, error: "missing" });
}

{
  const fake = createFakeIndexedDB();
  const w = loadWorker(async () => {
    throw new Error("must not fetch");
  }, { indexedDB: fake.indexedDB });
  const DAY = 24 * 60 * 60 * 1000;
  const now = Date.now();
  await w.request({
    type: "wat-media-put",
    rec: { key: "stale", size: 10, at: now - 5 * DAY, data: "aGk=" },
    limits: noAgeLimits,
  });
  await w.request({
    type: "wat-media-put",
    rec: { key: "stay", size: 10, at: now, data: "aGk=" },
    limits: noAgeLimits,
  });
  w.setStored({
    settings: { media: { maxFiles: 100, maxBytes: 104857600, maxAgeDays: 2, clearOnStartup: false } },
  });
  w.startup();
  const pruned = await waitFor(
    async () => (await w.request({ type: "wat-media-has", key: "stale" })).found === false
  );
  check(
    "worker media: startup prunes old entries",
    [pruned, (await w.request({ type: "wat-media-has", key: "stay" })).found],
    [true, true]
  );
  w.setStored({
    settings: { media: { maxFiles: 100, maxBytes: 104857600, maxAgeDays: 30, clearOnStartup: true } },
  });
  w.startup();
  const cleared = await waitFor(
    async () => (await w.request({ type: "wat-media-stats" })).count === 0
  );
  check("worker media: startup clearOnStartup empties store", cleared, true);
}

/* ---- JID chat identity ---------------------------------------------- */

function identityNode({ attrs = {}, text = "", childrenBySelector = {} } = {}) {
  const map = new Map(Object.entries(attrs));
  return {
    textContent: text,
    attributes: Array.from(map, ([name, value]) => ({ name, value })),
    getAttribute(name) {
      return map.has(name) ? map.get(name) : null;
    },
    querySelectorAll(sel) {
      return childrenBySelector[sel] || [];
    },
  };
}

function loadChatIdentity({
  href = "https://web.whatsapp.com/",
  main = null,
  header = null,
  indexedDB: fakeIdb = undefined,
  watcher = undefined,
} = {}) {
  const sandbox = { console, location: { href } };
  if (fakeIdb) sandbox.indexedDB = fakeIdb;
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  const S = {
    main: ["main"],
    conversationHeader: ["header"],
    contactName: ["name"],
    messageRow: ["row"],
  };
  sandbox.WAT = {
    S: Object.assign(S, {
      pick(candidates) {
        if (candidates === S.main) return main;
        if (candidates === S.conversationHeader) return header;
        if (candidates === S.contactName) return null;
        if (candidates === S.messageRow) return main && main.firstMessage ? main.firstMessage : null;
        return null;
      },
    }),
    i18n: { t: (key, fallback) => fallback || key },
    watcher: watcher || { requestApply() {} },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(read("src/content/core/chat-identity.js"), ctx, {
    filename: "src/content/core/chat-identity.js",
  });
  return sandbox.WAT;
}

{
  const msg = identityNode({ attrs: { "data-id": "false_999@c.us_1" } });
  const header = identityNode({ childrenBySelector: { name: [identityNode({ text: "Alice" })] } });
  const main = identityNode({ childrenBySelector: { "[data-id]": [msg] } });
  main.firstMessage = msg;

  const fromUrl = loadChatIdentity({
    href: "https://web.whatsapp.com/#12345@c.us",
    main,
    header,
  });
  check("chat identity: URL JID wins", fromUrl.chat.identify(), {
    key: "12345@c.us",
    jid: "12345@c.us",
    label: "Alice",
    source: "url",
  });

  const msgs = [
    identityNode({ attrs: { "data-id": "false_123456789@lid_A" } }),
    identityNode({ attrs: { "data-id": "true_123456789@lid_B" } }),
    identityNode({ attrs: { "data-id": "false_123456789@lid_C" } }),
    identityNode({ attrs: { "data-id": "false_5511999@c.us_D" } }),
  ];
  const anonMain = identityNode({ childrenBySelector: { "[data-id]": msgs } });
  anonMain.firstMessage = msgs[0];
  const fromMessages = loadChatIdentity({ main: anonMain, header });
  check("chat identity: message data-id JID used", fromMessages.chat.identify(), {
    key: "123456789@lid",
    jid: "123456789@lid",
    label: "Alice",
    source: "message-data-id",
  });

  const contactJid = identityNode({ attrs: { "data-jid": "777@newsletter" }, text: "Channel" });
  const attrHeader = identityNode({ childrenBySelector: { name: [contactJid] } });
  const emptyMain = identityNode({ childrenBySelector: { "[data-id]": [] } });
  const fromAttr = loadChatIdentity({ main: emptyMain, header: attrHeader });
  check("chat identity: attribute JID found", fromAttr.chat.identify(), {
    key: "777@newsletter",
    jid: "777@newsletter",
    label: "Channel",
    source: "attr:data-jid",
  });

  const chatAttrMain = identityNode({
    attrs: { "data-chat-id": "chat-xyz" },
    childrenBySelector: { "[data-id]": [] },
  });
  const bobHeader = identityNode({ childrenBySelector: { name: [identityNode({ text: "Bob" })] } });
  const fromChatAttr = loadChatIdentity({ main: chatAttrMain, header: bobHeader });
  check("chat identity: non-JID chat attr fallback", fromChatAttr.chat.identify(), {
    key: "chat-xyz",
    jid: null,
    label: "Bob",
    source: "attr:data-chat-id",
  });

  // Current clients stamp UI state on the pane, e.g. data-chat-theme="default".
  // Those values must never become the chat key: they collide across chats and
  // with the global default background ("two wallpapers" bug).
  const themeMain = identityNode({
    attrs: { "data-chat-theme": "default" },
    childrenBySelector: { "[data-id]": [] },
  });
  const fromTheme = loadChatIdentity({ main: themeMain, header: bobHeader });
  check("chat identity: UI-state attribute ignored", fromTheme.chat.identify(), {
    key: "Bob",
    jid: null,
    label: "Bob",
    source: "header",
  });

  const genericMain = identityNode({
    attrs: {
      "data-chat-ref": "default",
      "data-conversation-surface": "default_chat_wallpaper",
    },
    childrenBySelector: { "[data-id]": [] },
  });
  const fromGeneric = loadChatIdentity({ main: genericMain, header: bobHeader });
  check("chat identity: generic / wallpaper values rejected", fromGeneric.chat.identify(), {
    key: "Bob",
    jid: null,
    label: "Bob",
    source: "header",
  });

  // Pane state flags with "chat" in the attribute name, value "1": these used
  // to become the chat key for every conversation, so one chat's wallpaper
  // applied everywhere and overrode the global default.
  const flagMain = identityNode({
    attrs: {
      "data-chat-open": "1",
      "data-chat-id": "1",
      "data-chat-active": "1",
      "data-conversation-active": "1",
    },
    childrenBySelector: { "[data-id]": [] },
  });
  const fromFlags = loadChatIdentity({ main: flagMain, header: bobHeader });
  check("chat identity: pane state flags (value 1) are not chat keys", fromFlags.chat.identify(), {
    key: "Bob",
    jid: null,
    label: "Bob",
    source: "header",
  });

  // Header chrome labels (avatar titles, buttons) must be skipped in favour of
  // the real contact name instead of keying every chat to "Profile details".
  const uiHeader = identityNode({
    childrenBySelector: {
      name: [
        identityNode({ attrs: { title: "Profile details" }, text: "Profile details" }),
        identityNode({ attrs: { title: "Mario" }, text: "Mario" }),
      ],
    },
  });
  const uiMain = identityNode({ childrenBySelector: { "[data-id]": [] } });
  const fromUiHeader = loadChatIdentity({ main: uiMain, header: uiHeader });
  check("chat identity: static header UI labels skipped", fromUiHeader.chat.identify(), {
    key: "Mario",
    jid: null,
    label: "Mario",
    source: "header",
  });

  const nameMain = identityNode({ childrenBySelector: { "[data-id]": [] } });
  const fromHeader = loadChatIdentity({ main: nameMain, header: bobHeader });
  check("chat identity: header name fallback", fromHeader.chat.identify(), {
    key: "Bob",
    jid: null,
    label: "Bob",
    source: "header",
  });

  const unnamed = loadChatIdentity({ main: nameMain, header: identityNode() });
  check("chat identity: unknown fallback", unnamed.chat.identify(), {
    key: "__unknown__",
    jid: null,
    label: "Unnamed chat",
    source: "fallback",
  });
  check("chat identity: no open chat returns null", loadChatIdentity().chat.identify(), null);
  check(
    "chat identity: JID helpers",
    [
      fromUrl.chat.isJid("123@c.us"),
      fromUrl.chat.isJid("123@lid"),
      fromUrl.chat.isJid("Bob"),
      fromUrl.chat.jidFromDataId("true_555@g.us_ABC"),
      fromUrl.chat.jidFromDataId("not-a-message-id"),
    ],
    [true, true, false, "555@g.us", null]
  );
}

/* ---- background resolution / default fallback probe ----------------- */

function loadChatBackgroundFeature(options = {}) {
  const shared = loadShared();
  const attrs = new Map();
  // #main is both the paint host and the pane root in current WhatsApp Web.
  const paneAttrs = attrs;
  const styleProps = new Map();
  /** Deferred reads for the pending-paint test: the first get waits for release(). */
  const pendingGets = [];
  let deferredGetUsed = false;
  const host = {
    id: "main",
    tagName: "DIV",
    closest(sel) {
      return sel === "#main" ? host : null;
    },
    parentElement: null,
    style: {
      setProperty(k, v) {
        styleProps.set(k, String(v));
      },
      removeProperty(k) {
        styleProps.delete(k);
      },
      getPropertyValue(k) {
        return styleProps.get(k) || "";
      },
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    matches() {
      return true;
    },
  };
  // Keep in sync with LAYER_SELECTOR in src/content/features/chat-background.js.
  const LAYER_SEL =
    '[data-testid^="conversation-background"], ' +
    '[data-testid^="stock-wallpaper"], ' +
    "[data-asset-wallpaper], " +
    "[data-asset-chat-background-light], " +
    "[data-asset-chat-background-dark], " +
    "[data-asset-chat-background-beige], " +
    "[data-asset-chat-background]";
  let layers = [];
  const storage = {};
  let currentSettings = shared.clone(shared.DEFAULTS);
  let currentChat = null;
  let spec = null;
  const sandbox = {
    console,
    document: {
      querySelectorAll(sel) {
        if (sel === "[data-wat-chat-bg]") return attrs.has("data-wat-chat-bg") ? [host] : [];
        if (sel === "[data-wat-bg-pane]") {
          return attrs.has("data-wat-bg-pane") ? [host] : [];
        }
        if (sel === "[data-wat-bg-pending]") {
          return attrs.get("data-wat-bg-pending") === "1" ? [host] : [];
        }
        if (sel === LAYER_SEL) return layers;
        return [];
      },
    },
    chrome: {
      storage: {
        local: {
          async get(key) {
            if (options.deferFirstGet && !deferredGetUsed && typeof key === "string") {
              deferredGetUsed = true;
              return new Promise((resolve) => {
                pendingGets.push(() => resolve(key in storage ? { [key]: storage[key] } : {}));
              });
            }
            if (typeof key === "string") return key in storage ? { [key]: storage[key] } : {};
            return Object.assign({}, storage);
          },
          async set(obj) {
            Object.assign(storage, obj);
          },
          async remove(key) {
            if (Array.isArray(key)) for (const k of key) delete storage[k];
            else delete storage[key];
          },
        },
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.WAT_SHARED = shared;
  const S = {
    chatBackground: ["#main"],
    pick() {
      return host;
    },
    whichSelector() {
      return "#main";
    },
  };
  sandbox.WAT = {
    util: {
      normaliseLabel: (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase(),
    },
    i18n: { t: (key, fallback) => (fallback === undefined ? key : fallback) },
    S,
    chat: { identify: () => currentChat },
    features: {
      register(id, s) {
        spec = s;
      },
      getSettings() {
        return currentSettings;
      },
    },
    watcher: { requestApply() {} },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(read("src/shared/defaults.js"), ctx, { filename: "src/shared/defaults.js" });
  vm.runInContext(read("src/content/features/chat-background.js"), ctx, {
    filename: "src/content/features/chat-background.js",
  });
  return {
    NS: sandbox.WAT,
    spec: () => spec,
    attrs,
    paneAttrs,
    styleProps,
    storage,
    setChat(chat) {
      currentChat = chat;
    },
    setLayers(next) {
      layers = next;
    },
    releaseStorage() {
      while (pendingGets.length) pendingGets.shift()();
    },
    setBackgrounds(backgrounds) {
      currentSettings = shared.merge(shared.DEFAULTS, { backgrounds });
      currentSettings.backgrounds = shared.sanitizeBackgrounds(currentSettings.backgrounds);
      spec.apply(currentSettings);
    },
  };
}

{
  const f = loadChatBackgroundFeature();
  f.setChat({ key: "123@c.us", jid: "123@c.us", label: "Bob", source: "message-data-id" });

  f.setBackgrounds({
    enabled: true,
    dim: 0.35,
    default: { type: "color", value: "#112233", fit: "cover", at: 1 },
    items: [],
  });
  let report = await f.NS.backgrounds.probe();
  check(
    "backgrounds: default fallback paints chat",
    [f.attrs.get("data-wat-chat-bg"), f.styleProps.get("--wat-bg-color"), f.styleProps.get("--wat-bg-image")],
    ["1", "#112233", "none"]
  );
  check(
    "backgrounds: probe reports default source",
    [report.entryFound, report.entrySource, report.defaultUsed, report.entryId, report.entryType, report.applied, report.problems.length],
    [true, "default", true, "default", "color", true, 0]
  );

  f.setBackgrounds({
    enabled: true,
    dim: 0.35,
    default: { type: "color", value: "#112233", fit: "cover", at: 1 },
    items: [{ id: "c1", key: "123@c.us", label: "Bob", type: "color", value: "#ABCDEF", fit: "cover", at: 2 }],
  });
  report = await f.NS.backgrounds.probe();
  check(
    "backgrounds: per-chat entry overrides default",
    [f.styleProps.get("--wat-bg-color"), report.entrySource, report.entryId, report.defaultUsed],
    ["#abcdef", "chat", "c1", false]
  );

  f.setBackgrounds({
    enabled: true,
    dim: 0.35,
    default: { type: "color", value: "#112233", fit: "cover", at: 1 },
    items: [{ id: "l1", key: "Bob", label: "Bob", type: "color", value: "#00ff00", fit: "cover", at: 3 }],
  });
  report = await f.NS.backgrounds.probe();
  check(
    "backgrounds: legacy label entry still matches JID chat",
    [f.styleProps.get("--wat-bg-color"), report.entrySource, report.entryId],
    ["#00ff00", "legacy", "l1"]
  );

  f.setBackgrounds({
    enabled: true,
    dim: 0.35,
    default: { type: "gradient", value: "linear-gradient(#000, #111)", fit: "contain", at: 1 },
    items: [],
  });
  check(
    "backgrounds: default gradient paints",
    [f.styleProps.get("--wat-bg-image"), f.styleProps.get("--wat-bg-size")],
    ["linear-gradient(#000, #111)", "contain"]
  );

  f.setBackgrounds({
    enabled: false,
    dim: 0.35,
    default: { type: "color", value: "#112233", fit: "cover", at: 1 },
    items: [],
  });
  check(
    "backgrounds: disabled clears painted background",
    [f.attrs.has("data-wat-chat-bg"), f.styleProps.has("--wat-bg-color")],
    [false, false]
  );
}

/* ---- mis-keyed entries, legacy label adoption, layer suppression ------- */

{
  const f = loadChatBackgroundFeature();

  // The reported live case: a chat entry saved with the UI-state value
  // "default" as its key (label "amore"), while a global default background
  // also exists. Both wallpapers looked configured at once.
  f.setChat({ key: "amore", jid: null, label: "amore", source: "header" });
  f.setLayers([{}, {}]);
  f.setBackgrounds({
    enabled: true,
    dim: 0.35,
    default: { type: "color", value: "#112233", fit: "cover", at: 1 },
    items: [
      { id: "bad1", key: "default", label: "amore", type: "color", value: "#00ff00", fit: "cover", at: 4 },
    ],
  });
  let report = await f.NS.backgrounds.probe();
  check(
    "backgrounds: mis-keyed entry adopted by label",
    [report.entryFound, report.entrySource, report.entryId, report.defaultUsed],
    [true, "legacy", "bad1", false]
  );
  check(
    "backgrounds: pane marked, extra layers reported",
    [f.paneAttrs.get("data-wat-bg-pane"), report.layersFound, report.layersHidden],
    ["1", 2, 2]
  );
  check(
    "backgrounds: #main painted without the layer-only marker",
    [report.paintHostSelector === "#main", f.attrs.has("data-wat-bg-wallpaper-off")],
    [true, false]
  );

  // Once the same chat is properly JID-identified, the entry is still adopted.
  f.setChat({
    key: "15551234567@c.us",
    jid: "15551234567@c.us",
    label: "amore",
    source: "message-data-id",
  });
  report = await f.NS.backgrounds.probe();
  check(
    "backgrounds: JID chat adopts mis-keyed entry by label",
    [report.entrySource, report.entryId],
    ["legacy", "bad1"]
  );

  // A JID-keyed entry is never stolen through label matching.
  f.setBackgrounds({
    enabled: true,
    dim: 0.35,
    default: { type: "color", value: "#112233", fit: "cover", at: 1 },
    items: [
      { id: "jid1", key: "111@c.us", label: "amore", type: "color", value: "#0000aa", fit: "cover", at: 6 },
    ],
  });
  report = await f.NS.backgrounds.probe();
  check(
    "backgrounds: JID entry not stolen by label",
    [report.entrySource, report.entryId, report.defaultUsed],
    ["default", "default", true]
  );

  f.setBackgrounds({ enabled: false, items: [] });
  check(
    "backgrounds: pane marker cleared with the background",
    [f.attrs.has("data-wat-chat-bg"), f.paneAttrs.has("data-wat-bg-pane")],
    [false, false]
  );
}

/* ---- per-chat wallpaper must not leak to other chats ------------------- */

{
  const f = loadChatBackgroundFeature();

  // Real-world stored state: one chat wallpaper keyed "1" (from a pane state
  // flag), label "amore", plus a global default (black). The wallpaper must
  // apply only to the chat labelled "amore"; every other chat keeps the default.
  const leakCfg = {
    enabled: true,
    dim: 0.35,
    default: { type: "none", value: "#000000", fit: "cover", at: 1 },
    items: [
      { id: "m1", key: "1", label: "amore", type: "color", value: "#aa00aa", fit: "cover", at: 2 },
    ],
  };
  f.setChat({ key: "amore", jid: null, label: "amore", source: "header" });
  f.setBackgrounds(leakCfg);
  let report = await f.NS.backgrounds.probe();
  check(
    "backgrounds: numeric mis-keyed entry adopted only by its own label",
    [report.entrySource, report.entryId, f.styleProps.get("--wat-bg-color")],
    ["legacy", "m1", "#aa00aa"]
  );

  f.setChat({ key: "Luigi", jid: null, label: "Luigi", source: "header" });
  f.setBackgrounds(leakCfg);
  report = await f.NS.backgrounds.probe();
  check(
    "backgrounds: other chat keeps global default (no wallpaper leak)",
    [
      report.entrySource,
      report.entryId,
      report.defaultUsed,
      f.styleProps.get("--wat-bg-color"),
      f.attrs.get("data-wat-chat-bg"),
    ],
    ["default", "default", true, "#000000", "1"]
  );

  // An anonymous/fallback chat identity must never claim per-chat entries,
  // even stale ones keyed "__unknown__" or by a placeholder label.
  f.setChat({ key: "__unknown__", jid: null, label: "Unnamed chat", source: "fallback" });
  f.setBackgrounds({
    enabled: true,
    dim: 0.35,
    default: { type: "color", value: "#112233", fit: "cover", at: 1 },
    items: [
      { id: "u1", key: "__unknown__", label: "Unnamed chat", type: "color", value: "#ff0000", fit: "cover", at: 2 },
      { id: "d1", key: "1", label: "Profile details", type: "color", value: "#00ff00", fit: "cover", at: 3 },
    ],
  });
  report = await f.NS.backgrounds.probe();
  check(
    "backgrounds: fallback chat uses default and ignores placeholder entries",
    [report.entrySource, report.entryId, f.styleProps.get("--wat-bg-color")],
    ["default", "default", "#112233"]
  );
}

/* ---- probe during the async image read reports "applying", not a false
       "data-wat-chat-bg was never set" ----------------------------------- */

{
  const f = loadChatBackgroundFeature({ deferFirstGet: true });
  const img = "data:image/jpeg;base64,AAAA";
  f.storage["watBg:img1"] = img;
  f.setChat({ key: "amore", jid: null, label: "amore", source: "header" });
  f.setBackgrounds({
    enabled: true,
    dim: 0.35,
    items: [
      { id: "img1", key: "amore", label: "amore", type: "image", value: "", fit: "cover", at: 1 },
    ],
  });

  // The storage read for the image has not resolved yet: the host carries the
  // pending marker and no wallpaper attribute, exactly like the report the
  // user saw right after pressing Update.
  let report = await f.NS.backgrounds.probe();
  check(
    "backgrounds: probe during image read reports pending, no false problem",
    [
      report.entryId,
      report.applied,
      report.paintPending,
      report.imageInStorage,
      report.problems.length,
    ],
    ["img1", false, true, true, 0]
  );
  check(
    "backgrounds: host marked pending while the image loads",
    [f.attrs.get("data-wat-bg-pending"), f.attrs.has("data-wat-chat-bg")],
    ["1", false]
  );

  // Let the storage read resolve: the image paints and the pending marker goes.
  f.releaseStorage();
  await new Promise((resolve) => setTimeout(resolve, 0));
  report = await f.NS.backgrounds.probe();
  check(
    "backgrounds: probe settles to applied after image read",
    [report.applied, report.paintPending, report.problems.length, f.attrs.has("data-wat-bg-pending")],
    [true, false, 0, false]
  );
  check(
    "backgrounds: image data URL painted and pane marked",
    [
      (f.styleProps.get("--wat-bg-image") || "").endsWith(
        'url("data:image/jpeg;base64,AAAA")'
      ),
      f.paneAttrs.get("data-wat-bg-pane"),
    ],
    [true, "1"]
  );

  // A genuinely unpainted entry (no image stored, nothing pending) still
  // reports the real problem instead of hiding it.
  f.storage = {};
  const g = loadChatBackgroundFeature();
  g.setChat({ key: "amore", jid: null, label: "amore", source: "header" });
  g.setBackgrounds({
    enabled: true,
    dim: 0.35,
    items: [
      { id: "gone", key: "amore", label: "amore", type: "image", value: "", fit: "cover", at: 1 },
    ],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  report = await g.NS.backgrounds.probe();
  check(
    "backgrounds: missing image still reported after settle",
    [report.applied, report.paintPending, report.imageInStorage, report.problems.length > 0],
    [false, false, false, true]
  );
}

/* ---- image fit, position and effects ---------------------------------- */

{
  const f = loadChatBackgroundFeature();
  const img = "data:image/jpeg;base64,AAAA";
  f.storage["watBg:img-fx"] = img;
  f.setChat({ key: "amore", jid: null, label: "amore", source: "header" });

  f.setBackgrounds({
    enabled: true,
    dim: 0.35,
    default: null,
    items: [
      {
        id: "img-fx",
        key: "amore",
        label: "amore",
        type: "image",
        value: "",
        fit: "tile",
        position: "bottom right",
        blur: 4,
        brightness: 1.2,
        contrast: 1.1,
        saturate: 1.5,
        grayscale: 0.2,
        sharpen: 0,
        at: 1,
      },
    ],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  check(
    "backgrounds: tile fit and anchor applied",
    [
      f.styleProps.get("--wat-bg-size"),
      f.styleProps.get("--wat-bg-repeat"),
      f.styleProps.get("--wat-bg-position"),
    ],
    ["auto", "repeat", "bottom right"]
  );
  check(
    "backgrounds: image effects build CSS filter and blur scale",
    [
      f.attrs.get("data-wat-bg-fx"),
      f.styleProps.get("--wat-bg-filter"),
      f.styleProps.get("--wat-bg-scale"),
    ],
    [
      "1",
      "blur(4px) brightness(1.2) contrast(1.1) saturate(1.5) grayscale(0.2)",
      "1.013",
    ]
  );

  f.setBackgrounds({
    enabled: true,
    dim: 0.35,
    default: null,
    items: [
      {
        id: "img-fx",
        key: "amore",
        label: "amore",
        type: "image",
        value: "",
        fit: "fill",
        position: "top",
        at: 1,
      },
    ],
  });
  check(
    "backgrounds: stretch fit, neutral effects clear fx marker",
    [
      f.styleProps.get("--wat-bg-size"),
      f.styleProps.get("--wat-bg-repeat"),
      f.styleProps.get("--wat-bg-position"),
      f.attrs.has("data-wat-bg-fx"),
      f.styleProps.get("--wat-bg-filter"),
      f.styleProps.get("--wat-bg-scale"),
    ],
    ["100% 100%", "no-repeat", "top", false, "none", "1"]
  );

  f.setBackgrounds({ enabled: false, items: [] });
  check(
    "backgrounds: fit/effect properties cleared on disable",
    [
      f.styleProps.has("--wat-bg-repeat"),
      f.styleProps.has("--wat-bg-position"),
      f.styleProps.has("--wat-bg-filter"),
      f.styleProps.has("--wat-bg-scale"),
      f.attrs.has("data-wat-bg-fx"),
    ],
    [false, false, false, false, false]
  );
}

/* ---- popup media limits and default background editor --------------- */

{
  const p = popupSandbox();
  const refreshMediaStats = vm.runInContext("refreshMediaStats", p.ctx);
  p.setMediaStats({ ok: true, count: 2, bytes: 2048, oldestAt: Date.now() - 1000 });
  await refreshMediaStats();
  const detail = p.getEl("#media-detail").textContent;
  check(
    "popup media: detail shows oldest and limits",
    detail.includes("Oldest cached item:") &&
      detail.includes("Limits: 100 files · 100.0 MB · 30 days"),
    true
  );

  const pruneMediaSettings = vm.runInContext("pruneMediaSettings", p.ctx);
  p.runtimeMessages.length = 0;
  await pruneMediaSettings();
  const pruneMsg = p.runtimeMessages.find((m) => m.type === "wat-media-prune");
  check(
    "popup media: prune sends sanitized limits",
    pruneMsg && pruneMsg.limits,
    { maxFiles: 100, maxBytes: 104857600, maxAgeDays: 30, clearOnStartup: false }
  );
  check(
    "popup media: prune refreshes stats",
    p.runtimeMessages.map((m) => m.type),
    ["wat-media-prune", "wat-media-stats"]
  );
}

{
  const input = fakeEl("input");
  input.type = "number";
  input.dataset = { setting: "media.maxAgeDays", number: "1" };
  input.value = "0";
  const p = popupSandbox({ controls: [input], extraScripts: ["src/popup/popup.js"] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  input.value = "7";
  const handler = input.listeners.change && input.listeners.change[0];
  check("popup media: number control listener bound", typeof handler, "function");
  p.runtimeMessages.length = 0;
  await handler();
  check("popup media: limit change persisted", p.getStored().settings.media.maxAgeDays, 7);
  const prune = p.runtimeMessages.find((m) => m.type === "wat-media-prune");
  check("popup media: limit change prunes cache", prune ? prune.limits.maxAgeDays : null, 7);
}

{
  const p = popupSandbox();
  const saveDefaultBackground = vm.runInContext("saveDefaultBackground", p.ctx);
  const loadDefaultEditor = vm.runInContext("loadDefaultEditor", p.ctx);
  const removeDefaultBackground = vm.runInContext("removeDefaultBackground", p.ctx);
  const defaultBg = () => {
    const stored = p.getStored();
    return stored && stored.settings ? stored.settings.backgrounds.default : null;
  };

  p.getEl("#bg-default-type").value = "gradient";
  p.getEl("#bg-default-gradient").value = "linear-gradient(160deg, #0f2027, #2c5364)";
  p.getEl("#bg-default-fit").value = "contain";
  await saveDefaultBackground();
  const saved = defaultBg();
  check(
    "popup default background: saved with fixed identity",
    [saved && saved.id, saved && saved.key, saved && saved.type, saved && saved.value, saved && saved.fit],
    ["default", "__default__", "gradient", "linear-gradient(160deg, #0f2027, #2c5364)", "contain"]
  );
  check(
    "popup default background: applied note",
    p.getEl("#bg-default-note").textContent,
    "Default background applied."
  );

  await loadDefaultEditor();
  check(
    "popup default background: editor loaded from settings",
    [
      p.getEl("#bg-default-type").value,
      p.getEl("#bg-default-gradient").value,
      p.getEl("#bg-default-fit").value,
    ],
    ["gradient", "linear-gradient(160deg, #0f2027, #2c5364)", "contain"]
  );

  const png = "data:image/png;base64,iVBORw0KGgo=";
  p.getEl("#bg-default-type").value = "image";
  p.getEl("#bg-default-fit").value = "cover";
  vm.runInContext(`stagedDefaultImage = ${JSON.stringify(png)}`, p.ctx);
  await saveDefaultBackground();
  check(
    "popup default background: image stored locally",
    [defaultBg() && defaultBg().type, p.localWrites.some((w) => w["watBg:default"] === png)],
    ["image", true]
  );

  await removeDefaultBackground();
  check("popup default background: removed from settings", defaultBg(), null);
  check(
    "popup default background: image removed and note shown",
    [p.localRemoved.includes("watBg:default"), p.getEl("#bg-default-note").textContent],
    [true, "Default background removed."]
  );
}

/* ---- popup default background: fit / position / effects --------------- */

{
  const p = popupSandbox();
  const saveDefaultBackground = vm.runInContext("saveDefaultBackground", p.ctx);
  const loadDefaultEditor = vm.runInContext("loadDefaultEditor", p.ctx);
  p.getEl("#bg-default-type").value = "image";
  vm.runInContext('stagedDefaultImage = "data:image/jpeg;base64,AAAA"', p.ctx);
  p.getEl("#bg-default-fit").value = "tile";
  p.getEl("#bg-default-position").value = "bottom right";
  p.getEl("#bg-default-blur").value = "5";
  p.getEl("#bg-default-brightness").value = "120";
  p.getEl("#bg-default-contrast").value = "90";
  p.getEl("#bg-default-saturate").value = "150";
  p.getEl("#bg-default-grayscale").value = "25";
  p.getEl("#bg-default-sharpen").value = "50";
  await saveDefaultBackground();
  const saved = p.getStored().settings.backgrounds.default;
  check(
    "popup default background: fit/position/effects stored",
    [
      saved.fit,
      saved.position,
      saved.blur,
      saved.brightness,
      saved.contrast,
      saved.saturate,
      saved.grayscale,
      saved.sharpen,
    ],
    ["tile", "bottom right", 5, 1.2, 0.9, 1.5, 0.25, 0.5]
  );
  // Change the controls, then reload: the stored values must come back.
  p.getEl("#bg-default-fit").value = "cover";
  p.getEl("#bg-default-position").value = "center";
  p.getEl("#bg-default-blur").value = "0";
  p.getEl("#bg-default-sharpen").value = "0";
  await loadDefaultEditor();
  check(
    "popup default background: fit/position/effects reloaded",
    [
      p.getEl("#bg-default-fit").value,
      p.getEl("#bg-default-position").value,
      p.getEl("#bg-default-blur").value,
      p.getEl("#bg-default-brightness").value,
      p.getEl("#bg-default-contrast").value,
      p.getEl("#bg-default-saturate").value,
      p.getEl("#bg-default-grayscale").value,
      p.getEl("#bg-default-sharpen").value,
    ],
    ["tile", "bottom right", "5", "120", "90", "150", "25", "50"]
  );
}

/* ---- popup adopts and re-keys mis-keyed background entries ------------- */

{
  const chat = { key: "amore", jid: null, label: "amore", source: "header" };
  const p = popupSandbox({
    extraScripts: ["src/popup/popup.js"],
    initialStored: {
      settings: {
        backgrounds: {
          enabled: true,
          items: [
            {
              id: "bg-x",
              key: "default",
              label: "amore",
              type: "color",
              value: "#123456",
              fit: "cover",
              at: 5,
            },
          ],
        },
      },
    },
    tabResponder: (msg) => (msg.type === "identify-chat" ? { ok: true, chat } : null),
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  p.setTabs([{ id: 9 }]);

  const detectChat = vm.runInContext("detectChat", p.ctx);
  await detectChat();
  check(
    "popup backgrounds: mis-keyed entry adopted on detect",
    [vm.runInContext("editingId", p.ctx), p.getEl("#bg-chat-key").textContent],
    ["bg-x", "amore"]
  );

  const saveBackground = vm.runInContext("saveBackground", p.ctx);
  await saveBackground();
  const items = p.getStored().settings.backgrounds.items;
  check(
    "popup backgrounds: save re-keys the adopted entry",
    items.map((i) => [i.id, i.key, i.label, i.type, i.value]),
    [["bg-x", "amore", "amore", "color", "#123456"]]
  );
}

{
  // A placeholder/state identity ("1") is not a usable chat key: the popup
  // must treat it as "no chat open" and refuse to save under it.
  const badChat = { key: "1", jid: null, label: "amore", source: "attr:data-chat-open" };
  const p = popupSandbox({
    extraScripts: ["src/popup/popup.js"],
    initialStored: { settings: { backgrounds: { enabled: true, items: [] } } },
    tabResponder: (msg) => (msg.type === "identify-chat" ? { ok: true, chat: badChat } : null),
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  p.setTabs([{ id: 9 }]);
  const detectChat = vm.runInContext("detectChat", p.ctx);
  await detectChat();
  check(
    "popup backgrounds: placeholder chat key rejected as no chat",
    [
      vm.runInContext("activeChat", p.ctx),
      p.getEl("#bg-chat-name").textContent,
      p.getEl("#btn-bg-save").disabled,
    ],
    [null, "no chat open", true]
  );
}

{
  const base = {
    chatKey: "amore",
    chatLabel: "amore",
    entryFound: true,
    entrySource: "chat",
    defaultUsed: false,
    entryType: "image",
    entryId: "bg-1",
    paintHostSelector: '[data-testid="conversation-background-default_chat_wallpaper"]',
    layersFound: 1,
    layersHidden: 0,
    imageShape: "data-url (260 KB)",
    imageInStorage: true,
    storedKb: 260,
    problems: [],
  };
  let probes = 0;
  const p = popupSandbox({
    extraScripts: ["src/popup/popup.js"],
    tabResponder: (msg) => {
      if (msg.type !== "backgrounds-probe") return null;
      probes++;
      return {
        ok: true,
        report:
          probes === 1
            ? Object.assign({}, base, { applied: false, paintPending: true })
            : Object.assign({}, base, { applied: true, paintPending: false }),
      };
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  p.setTabs([{ id: 4 }]);

  const renderBackgroundStatus = vm.runInContext("renderBackgroundStatus", p.ctx);
  // The fake DOM keeps appended lines as children instead of aggregating
  // textContent, so read the lines the way a user would see them.
  const box = p.getEl("#bg-status");
  const readLines = (from) =>
    box.children
      .slice(from)
      .map((c) => c.textContent)
      .join("\n");
  const beforeFirst = box.children.length;
  await renderBackgroundStatus();
  const firstLines = readLines(beforeFirst);
  const afterFirst = box.children.length;
  check(
    "popup backgrounds: pending paint shown as applying, not 'never set'",
    [firstLines.includes("painted   applying…"), /never set|not set|was never/.test(firstLines)],
    [true, false]
  );
  await new Promise((resolve) => setTimeout(resolve, 650));
  const secondLines = readLines(afterFirst);
  check(
    "popup backgrounds: status refreshes to applied after the paint lands",
    [probes >= 2, secondLines.includes("painted   yes"), secondLines.includes("applying")],
    [true, true, false]
  );
}

/* ---- popup file pickers survive focus changes ------------------------ */

{
  const p = popupSandbox({ extraScripts: ["src/popup/popup.js"] });
  await new Promise((resolve) => setTimeout(resolve, 20));

  const click = async (sel) => {
    const el = p.getEl(sel);
    const handler = el.listeners.click && el.listeners.click[0];
    if (typeof handler !== "function") throw new Error(`no click handler for ${sel}`);
    await handler();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  await click("#btn-bg-image");
  await click("#btn-default-bg-image");
  await click("#btn-import");
  check(
    "popup picker: action popup opens persistent window per file input",
    p.windowCalls.map((call) => [call.type, call.url]),
    [
      [
        "popup",
        "chrome-extension://testext/src/popup/popup.html?standalone=1&focus=chat-image",
      ],
      [
        "popup",
        "chrome-extension://testext/src/popup/popup.html?standalone=1&focus=default-image",
      ],
      [
        "popup",
        "chrome-extension://testext/src/popup/popup.html?standalone=1&focus=import",
      ],
    ]
  );
  check(
    "popup picker: persistent window sizing is fixed",
    p.windowCalls.map((call) => [call.width, call.height, call.focused]),
    [
      [400, 700, true],
      [400, 700, true],
      [400, 700, true],
    ]
  );

  const chat = popupSandbox({
    extraScripts: ["src/popup/popup.js"],
    search: "?standalone=1&focus=chat-image",
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  check(
    "popup picker: chat image window opens editor in image mode",
    {
      standalone: chat.documentElement.classList.contains("standalone"),
      type: chat.getEl("#bg-type").value,
      note: chat.getEl("#bg-note").textContent,
    },
    {
      standalone: true,
      type: "image",
      note: "This window stays open while you choose an image. Pick one, then press Apply.",
    }
  );

  const fileInput = chat.getEl("#bg-image");
  const btn = chat.getEl("#btn-bg-image");
  await btn.listeners.click[0]();
  check(
    "popup picker: standalone choose button triggers input directly",
    [fileInput.clicks, chat.windowCalls.length],
    [1, 0]
  );

  const def = popupSandbox({
    extraScripts: ["src/popup/popup.js"],
    search: "?standalone=1&focus=default-image",
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  check(
    "popup picker: default wallpaper window opens editor in image mode",
    {
      type: def.getEl("#bg-default-type").value,
      note: def.getEl("#bg-default-note").textContent,
    },
    {
      type: "image",
      note: "This window stays open while you choose an image. Pick one, then press Apply.",
    }
  );
}

/* ---- custom dark palette (oled-dark feature) -------------------------- */

function loadOledFeature() {
  const shared = loadShared();
  function makeEl() {
    const classes = new Set();
    const styles = new Map();
    const attrs = new Map();
    return {
      classList: {
        add(...names) {
          for (const n of names) classes.add(n);
        },
        remove(...names) {
          for (const n of names) classes.delete(n);
        },
        contains(name) {
          return classes.has(name);
        },
        toggle(name, on) {
          if (on === undefined) {
            if (classes.has(name)) classes.delete(name);
            else classes.add(name);
          } else if (on) classes.add(name);
          else classes.delete(name);
        },
      },
      style: {
        setProperty(k, v) {
          styles.set(k, String(v));
        },
        removeProperty(k) {
          styles.delete(k);
        },
        getPropertyValue(k) {
          return styles.get(k) || "";
        },
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
    };
  }
  const html = makeEl();
  html.classList.add("dark");
  const body = makeEl();
  let spec = null;
  const sandbox = {
    console,
    document: {
      documentElement: html,
      body,
      head: makeEl(),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => makeEl(),
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.WAT_SHARED = shared;
  sandbox.WAT = {
    ROOT_CLASS: "wat-oled-dark",
    BUILD: "test",
    log() {},
    warn() {},
    util: {
      setClass(el, name, on) {
        el.classList.toggle(name, !!on);
      },
      el() {
        return makeEl();
      },
    },
    i18n: { t: (key, fallback) => (fallback === undefined ? key : fallback) },
    features: {
      register(id, s) {
        spec = s;
      },
    },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(read("src/shared/defaults.js"), ctx, { filename: "src/shared/defaults.js" });
  vm.runInContext(read("src/content/features/oled-dark.js"), ctx, {
    filename: "src/content/features/oled-dark.js",
  });
  return { shared, spec: () => spec, html };
}

{
  const f = loadOledFeature();
  const custom = {
    bg: "#120606",
    surface: "#1f0b0b",
    text: "#F5E8E8",
    accent: "#FF4D4D",
    bubbleOut: "#7A1F1F",
    bubbleIn: "#1A1111",
  };
  const baseDark = {
    enabled: true,
    palette: "custom",
    forceDarkTheme: false,
    blackBubbles: true,
    removeWallpaper: true,
    roundAvatars: false,
    custom,
  };
  f.spec().apply(f.shared.merge(f.shared.DEFAULTS, { dark: baseDark }));
  check(
    "dark: custom palette class, vars and RGB/on-accent computed",
    [
      f.html.classList.contains("wat-custom-palette"),
      f.html.classList.contains("wat-black-bubbles"),
      f.html.classList.contains("wat-soft-dark"),
      f.html.style.getPropertyValue("--wat-p-bg"),
      f.html.style.getPropertyValue("--wat-p-accent"),
      f.html.style.getPropertyValue("--wat-p-accent-rgb"),
      f.html.style.getPropertyValue("--wat-p-bubble-out-rgb"),
      f.html.style.getPropertyValue("--wat-p-on-accent"),
      f.html.style.getPropertyValue("--wat-p-text"),
    ],
    [
      true,
      false,
      false,
      "#120606",
      "#ff4d4d",
      "255, 77, 77",
      "122, 31, 31",
      "#ffffff",
      "#f5e8e8",
    ]
  );

  f.spec().apply(
    f.shared.merge(f.shared.DEFAULTS, {
      dark: Object.assign({}, baseDark, { palette: "oled" }),
    })
  );
  check(
    "dark: leaving custom palette removes class/vars, restores black bubbles",
    [
      f.html.classList.contains("wat-custom-palette"),
      f.html.classList.contains("wat-black-bubbles"),
      f.html.style.getPropertyValue("--wat-p-accent"),
      f.html.style.getPropertyValue("--wat-p-bg"),
    ],
    [false, true, "", ""]
  );

  f.spec().apply(
    f.shared.merge(f.shared.DEFAULTS, {
      dark: Object.assign({}, baseDark, { enabled: false }),
    })
  );
  check(
    "dark: disabling removes custom palette and dark classes",
    [
      f.html.classList.contains("wat-oled-dark"),
      f.html.classList.contains("wat-custom-palette"),
      f.html.style.getPropertyValue("--wat-p-accent"),
    ],
    [false, false, ""]
  );
}

/* ---- popup custom palette presets ------------------------------------- */

{
  const p = popupSandbox({ extraScripts: ["src/popup/popup.js"] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const applyPalettePreset = vm.runInContext("applyPalettePreset", p.ctx);
  await applyPalettePreset("red");
  const red = p.getStored().settings.dark.custom;
  check(
    "popup palette: red preset stored",
    [
      red.bg,
      red.surface,
      red.text,
      red.accent,
      red.bubbleOut,
      red.bubbleIn,
      p.getEl('[data-setting="dark.custom.accent"]').value,
    ],
    ["#120606", "#1f0b0b", "#f5e8e8", "#ff4d4d", "#7a1f1f", "#1a1111", "#ff4d4d"]
  );
  await applyPalettePreset("blue");
  check(
    "popup palette: blue preset replaces colours",
    (() => {
      const b = p.getStored().settings.dark.custom;
      return [b.accent, b.bubbleOut, b.bg];
    })(),
    ["#4d9dff", "#1f457a", "#060b14"]
  );
  await applyPalettePreset("does-not-exist");
  check(
    "popup palette: unknown preset ignored",
    p.getStored().settings.dark.custom.accent,
    "#4d9dff"
  );
}


/* ---- IndexedDB chat identity (current WhatsApp Web strips JIDs from DOM) */

function fakeModelStorageDb({ chats = [], messages = [] } = {}) {
  const stores = {
    chat: chats.map((c) => ({ key: c.jid, value: { name: c.name } })),
    message: messages.map((m) => ({ key: m.key, value: m.value || {} })),
  };
  const makeStore = (items) => ({
    openCursor(range, direction) {
      const req = {};
      let idx = direction === "prev" ? items.length - 1 : 0;
      const step = direction === "prev" ? -1 : 1;
      const tick = () => {
        setTimeout(() => {
          if (idx < 0 || idx >= items.length) {
            req.result = null;
          } else {
            const item = items[idx];
            idx += step;
            req.result = {
              key: item.key,
              value: item.value,
              continue() {
                tick();
              },
            };
          }
          if (req.onsuccess) req.onsuccess();
        }, 0);
      };
      tick();
      return req;
    },
    get(key) {
      const req = {};
      setTimeout(() => {
        const hit = items.find((it) => it.key === key);
        req.result = hit ? hit.value : undefined;
        if (req.onsuccess) req.onsuccess();
      }, 0);
      return req;
    },
  });
  const db = {
    objectStoreNames: ["chat", "message"],
    close() {},
    transaction(name) {
      return { abort() {}, objectStore: () => makeStore(stores[name] || []) };
    },
  };
  return {
    databases: () => Promise.resolve([{ name: "model-storage" }]),
    open() {
      const req = {};
      setTimeout(() => {
        req.result = db;
        if (req.onsuccess) req.onsuccess();
      }, 0);
      return req;
    },
  };
}

{
  const header = identityNode({ childrenBySelector: { name: [identityNode({ text: "amore" })] } });
  const bareMsg = "AC52B09D6AFB67D7F7420DEF03074F86";
  const msgNode = identityNode({ attrs: { "data-id": bareMsg } });
  const main = identityNode({ childrenBySelector: { "[data-id]": [msgNode] } });

  check(
    "chat identity: store key parsing (message key -> chat JID)",
    [
      loadChatIdentity().chat.parseStoreChatJid(
        "false_64760255135807@lid_" + bareMsg
      ),
      loadChatIdentity().chat.parseStoreChatJid(
        "true_15550100001@s.whatsapp.net_ABC"
      ),
      loadChatIdentity().chat.parseStoreChatJid("not-a-jid"),
    ],
    ["64760255135807@lid", "15550100001@c.us", null]
  );

  const idb = fakeModelStorageDb({
    messages: [{ key: "false_64760255135807@lid_" + bareMsg }],
  });
  const id = loadChatIdentity({ main, header, indexedDB: idb });
  const resolvedMsg = await id.chat.identifyAsync();
  check("chat identity: IndexedDB message-key JID resolves bare DOM msg id", resolvedMsg, {
    key: "64760255135807@lid",
    jid: "64760255135807@lid",
    label: "amore",
    source: "indexeddb",
  });

  // Unique chat-store name: resolves even with no rendered messages.
  const idbName = fakeModelStorageDb({
    chats: [{ jid: "15550100001@c.us", name: "Mario" }],
  });
  const marioHeader = identityNode({
    childrenBySelector: { name: [identityNode({ text: "Mario" })] },
  });
  const emptyMain = identityNode({ childrenBySelector: { "[data-id]": [] } });
  const fromName = loadChatIdentity({
    main: emptyMain,
    header: marioHeader,
    indexedDB: idbName,
  });
  check(
    "chat identity: unique chat-store name maps to phone JID",
    await fromName.chat.identifyAsync(),
    { key: "15550100001@c.us", jid: "15550100001@c.us", label: "Mario", source: "indexeddb" }
  );

  // Two contacts with the same display name: the visible message id decides.
  const dupIdb = fakeModelStorageDb({
    chats: [
      { jid: "111111111@lid", name: "Mario" },
      { jid: "222222222@lid", name: "Mario" },
    ],
    messages: [{ key: "true_222222222@lid_" + bareMsg }],
  });
  const dup = loadChatIdentity({
    main,
    header: marioHeader,
    indexedDB: dupIdb,
  });
  check(
    "chat identity: duplicate contact names disambiguated by message id",
    await dup.chat.identifyAsync(),
    { key: "222222222@lid", jid: "222222222@lid", label: "Mario", source: "indexeddb" }
  );

  // Sync identify falls back to the header name while the async lookup runs,
  // then switches to the JID and asks for a re-apply once it lands.
  let reapplied = 0;
  const idbSync = fakeModelStorageDb({
    messages: [{ key: "false_64760255135807@lid_" + bareMsg }],
  });
  const syncId = loadChatIdentity({
    main,
    header,
    indexedDB: idbSync,
    watcher: { requestApply: () => { reapplied += 1; } },
  });
  const before = syncId.chat.identify();
  await new Promise((r) => setTimeout(r, 30));
  const after = syncId.chat.identify();
  check(
    "chat identity: async lookup upgrades header fallback to JID and re-applies",
    [before.key, before.source, after.key, after.source, reapplied > 0],
    ["amore", "header", "64760255135807@lid", "indexeddb", true]
  );
}

/* ---- legacy name-keyed wallpaper migrates to JID (duplicate names safe) -- */

{
  const f = loadChatBackgroundFeature();
  const calls = [];
  f.NS.settings = {
    async get() {
      return {
        backgrounds: {
          enabled: true,
          dim: 0.35,
          default: null,
          items: [
            { id: "old1", key: "1", label: "Mario", type: "color", value: "#aa00aa", fit: "cover", at: 1 },
          ],
        },
      };
    },
    async replaceAll(next) {
      calls.push(next);
    },
  };
  f.setChat({ key: "64760255135807@lid", jid: "64760255135807@lid", label: "Mario", source: "indexeddb" });
  f.setBackgrounds({
    enabled: true,
    dim: 0.35,
    default: { type: "none", value: "#000000", fit: "cover", at: 1 },
    items: [
      { id: "old1", key: "1", label: "Mario", type: "color", value: "#aa00aa", fit: "cover", at: 1 },
    ],
  });
  await new Promise((r) => setTimeout(r, 10));
  const migrated = calls[0] && calls[0].backgrounds && calls[0].backgrounds.items[0];
  check(
    "backgrounds: legacy label-matched entry is re-keyed to the JID",
    [migrated && migrated.id, migrated && migrated.key],
    ["old1", "64760255135807@lid"]
  );
}

/* ---- video player seek bar: range inputs not given a grey block --------- */

{
  const css = read("src/content/features/oled-dark.css");
  check(
    "oled-dark css: range/checkbox inputs excluded from surface background rule",
    {
      excludesRange: /html\.wat-oled-dark input:not\(\[type="range"\]\)/.test(css),
      excludesCheckbox: /:not\(\[type="checkbox"\]\)/.test(css),
      noBareInputRule: !/html\.wat-oled-dark input\s*[,{]/.test(css),
    },
    { excludesRange: true, excludesCheckbox: true, noBareInputRule: true }
  );
}

console.log(failed ? `\n${failed} failing` : "\nall good");
process.exit(failed ? 1 : 0);
