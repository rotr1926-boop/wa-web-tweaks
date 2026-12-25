/**
 * Generates the README screenshots for WA Web Tweaks.
 *
 *   node tools/make-screenshots.mjs
 *   node tools/make-screenshots.mjs --browser /path/to/chromium
 *
 * The screenshots are produced from a synthetic WhatsApp-Web-like fixture
 * (tools/screenshot-fixture.html) with completely fabricated names, messages
 * and illustrations. No real conversation, account or image is involved.
 *
 * The real unpacked extension is loaded into headless Chromium/Chrome and its
 * actual settings are toggled between shots, so each screenshot shows what the
 * extension itself does to the page. `https://web.whatsapp.com/*` is fulfilled
 * locally over CDP Fetch interception; no network requests are made.
 *
 * Output: docs/screenshots/*.png (rendered at 2x, then downsampled to 1440x900
 * with ImageMagick when available). Node >= 18, no npm dependencies.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { accessSync, constants } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const OUT_DIR = join(ROOT, "docs", "screenshots");
const FIXTURE_URL = "https://web.whatsapp.com/";
const CHAT_JID = "15550100001@c.us";
const DELETED_ID = "false_15550100001@c.us_3EB0A1B2C3D8";
const DELETED_ORIGINAL = "Don't forget the projector for tomorrow's demo!";
const PAGE_W = 1440;
const PAGE_H = 900;
const DPR = 2;

const args = process.argv.slice(2);
let browserArg = process.env.WAT_BROWSER || process.env.CHROME_BIN || process.env.CHROMIUM_BIN || "";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--browser") browserArg = args[i + 1] || "";
  else if (args[i].startsWith("--browser=")) browserArg = args[i].slice("--browser=".length);
  else if (args[i] === "--help" || args[i] === "-h") {
    console.log("Usage: node tools/make-screenshots.mjs [--browser <path>]");
    process.exit(0);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---- tiny helpers -------------------------------------------------------- */

function isExecutable(file) {
  try {
    return statSync(file).isFile() && (accessSync(file, constants.X_OK), true);
  } catch (_) {
    return false;
  }
}

function findBrowser(explicit) {
  if (explicit) return isExecutable(explicit) ? explicit : null;
  const absolute = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/snap/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ];
  for (const p of absolute) if (isExecutable(p)) return p;
  for (const dir of String(process.env.PATH || "").split(delimiter)) {
    if (!dir) continue;
    for (const name of ["chromium", "chromium-browser", "google-chrome-stable", "google-chrome"]) {
      const p = join(dir, name);
      if (isExecutable(p)) return p;
    }
  }
  return null;
}

function magickBinary() {
  for (const bin of ["magick", "convert"]) {
    const probe = spawnSync(bin, ["-version"], { stdio: "ignore" });
    if (probe.status === 0) return bin;
  }
  return null;
}

function svgDataUrl(svg) {
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

/* ---- synthetic artwork --------------------------------------------------- */

function avatarSvg(initials, from, to) {
  const label = initials
    ? `<text x="48" y="61" text-anchor="middle" font-family="Noto Sans, DejaVu Sans, sans-serif" font-size="36" font-weight="600" fill="#ffffff">${initials}</text>`
    : `<circle cx="48" cy="38" r="14" fill="#ffffff" opacity="0.92"/><path d="M20 88c2-16 14-25 28-25s26 9 28 25" fill="#ffffff" opacity="0.92"/>`;
  return svgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">` +
      `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
      `<stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/>` +
      `</linearGradient></defs><rect width="96" height="96" fill="url(#g)"/>${label}</svg>`
  );
}

function photoSvg() {
  return svgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">` +
      `<defs>` +
      `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0" stop-color="#241457"/><stop offset="0.42" stop-color="#8a3d8f"/>` +
      `<stop offset="0.72" stop-color="#f0787a"/><stop offset="1" stop-color="#ffc27a"/>` +
      `</linearGradient>` +
      `<linearGradient id="lake" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0" stop-color="#f59c7b"/><stop offset="0.5" stop-color="#7c3f86"/>` +
      `<stop offset="1" stop-color="#241457"/>` +
      `</linearGradient>` +
      `<radialGradient id="glow" cx="0.5" cy="0.5" r="0.5">` +
      `<stop offset="0" stop-color="#ffe6a8" stop-opacity="0.95"/><stop offset="1" stop-color="#ffb36b" stop-opacity="0"/>` +
      `</radialGradient>` +
      `</defs>` +
      `<rect width="640" height="400" fill="url(#sky)"/>` +
      `<g fill="#fff" opacity="0.75">` +
      `<circle cx="60" cy="46" r="1.6"/><circle cx="132" cy="28" r="1.2"/><circle cx="205" cy="62" r="1.5"/>` +
      `<circle cx="280" cy="34" r="1.1"/><circle cx="545" cy="42" r="1.4"/><circle cx="592" cy="74" r="1.1"/>` +
      `<circle cx="488" cy="24" r="1.2"/><circle cx="92" cy="96" r="1.1"/><circle cx="370" cy="54" r="1.3"/>` +
      `</g>` +
      `<circle cx="452" cy="192" r="110" fill="url(#glow)"/>` +
      `<circle cx="452" cy="192" r="58" fill="#ffe3a3"/>` +
      `<path d="M0 262 90 196l72 44 96-84 104 78 70-52 108 72 100-56v202H0Z" fill="#3b2568"/>` +
      `<path d="M0 296 112 240l88 52 112-72 120 80 92-48 116 70v78H0Z" fill="#271650"/>` +
      `<rect y="292" width="640" height="108" fill="url(#lake)"/>` +
      `<g fill="#ffd39a" opacity="0.45">` +
      `<rect x="408" y="306" width="88" height="4" rx="2"/><rect x="424" y="320" width="56" height="4" rx="2"/>` +
      `<rect x="414" y="336" width="76" height="3" rx="1.5"/><rect x="436" y="352" width="32" height="3" rx="1.5"/>` +
      `<rect x="404" y="370" width="96" height="3" rx="1.5"/>` +
      `</g>` +
      `<path d="M300 70q16-14 32 0M334 54q14-12 28 0" fill="none" stroke="#1c1040" stroke-width="3" stroke-linecap="round"/>` +
      `<path d="M0 400V356l118-54 96 58 68-38 72 56 128-78 158 82v18Z" fill="#170c33"/>` +
      `</svg>`
  );
}

function chatBackgroundSvg() {
  let stars = "";
  let seed = 1234567;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 90; i++) {
    const x = Math.round(rnd() * 1600);
    const y = Math.round(rnd() * 520);
    const r = (0.8 + rnd() * 2).toFixed(1);
    const o = (0.35 + rnd() * 0.6).toFixed(2);
    stars += `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" opacity="${o}"/>`;
  }
  let stripes = "";
  for (let i = 0; i < 6; i++) {
    const y = 392 + i * 25;
    const h = 6 + i * 2.5;
    const half = 190 - i * 12;
    stripes += `<rect x="${800 - half}" y="${y}" width="${half * 2}" height="${h}" fill="#2a0f48" opacity="0.55"/>`;
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" viewBox="0 0 1600 1000">` +
    `<defs>` +
    `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="#0b0620"/><stop offset="0.45" stop-color="#2a1054"/>` +
    `<stop offset="0.78" stop-color="#8f2a7e"/><stop offset="1" stop-color="#e0568a"/>` +
    `</linearGradient>` +
    `<linearGradient id="sun" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="#ffe680"/><stop offset="0.55" stop-color="#ff8d6b"/>` +
    `<stop offset="1" stop-color="#ff4f8b"/>` +
    `</linearGradient>` +
    `<linearGradient id="water" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="#5a1d71"/><stop offset="0.45" stop-color="#26104a"/>` +
    `<stop offset="1" stop-color="#0b0820"/>` +
    `</linearGradient>` +
    `</defs>` +
    `<rect width="1600" height="1000" fill="url(#sky)"/>` +
    stars +
    `<circle cx="800" cy="430" r="205" fill="url(#sun)"/>` +
    stripes +
    `<path d="M0 620 190 470l150 104 190-170 200 160 150-110 210 168 190-140 170 120v92H0Z" fill="#241046"/>` +
    `<path d="M0 676 170 560l168 100 200-130 196 138 174-96 208 132 190-112 172 100v56H0Z" fill="#170a31"/>` +
    `<rect y="640" width="1600" height="360" fill="url(#water)"/>` +
    `<g fill="#ff7f9f" opacity="0.28">` +
    `<rect x="668" y="664" width="264" height="7" rx="3.5"/><rect x="704" y="690" width="192" height="6" rx="3"/>` +
    `<rect x="632" y="720" width="336" height="6" rx="3"/><rect x="690" y="752" width="220" height="5" rx="2.5"/>` +
    `<rect x="650" y="790" width="300" height="5" rx="2.5"/><rect x="712" y="832" width="176" height="4" rx="2"/>` +
    `<rect x="620" y="880" width="360" height="4" rx="2"/>` +
    `<rect x="742" y="936" width="116" height="3" rx="1.5"/>` +
    `</g>` +
    `<g stroke="#ff7f9f" stroke-opacity="0.12" stroke-width="2">` +
    `<path d="M800 640 200 1000M800 640 500 1000M800 640 800 1000M800 640 1100 1000M800 640 1400 1000"/>` +
    `<path d="M0 730h1600M0 820h1600M0 920h1600"/>` +
    `</g>` +
    `<path d="M0 1000V760l150-150 120 60 90-94v424Z" fill="#0c061d" opacity="0.9"/>` +
    `<path d="M1600 1000V724l-140 54-120-110-100 88v244Z" fill="#0c061d" opacity="0.9"/>` +
    `</svg>`
  );
}

function doodleSvg() {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320">` +
    `<g fill="none" stroke="#000000" stroke-opacity="0.055" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M28 46h56a10 10 0 0 1 10 10v24a10 10 0 0 1-10 10H58l-14 12V90h-4a10 10 0 0 1-12-10V56a10 10 0 0 1 10-10Z"/>` +
    `<path d="M48 68h24M48 78h14"/>` +
    `<path d="m150 30 6 15 16 1-12 10 4 16-14-9-14 9 4-16-12-10 16-1Z"/>` +
    `<circle cx="252" cy="64" r="20"/><path d="M252 48v32M236 64h32"/>` +
    `<path d="M72 148c0-10 8-17 18-17 8 0 14 4 17 10 2-1 4-1 6-1 9 0 16 7 16 16s-7 16-16 16H84c-7 0-12-5-12-12Z"/>` +
    `<path d="M168 140 226 124l-22 30 10 4-32 8 12-14Z"/><path d="m182 148 22-10"/>` +
    `<circle cx="258" cy="222" r="22"/><path d="M248 216v1M268 216v1"/><path d="M247 230c6 6 16 6 22 0"/>` +
    `<path d="M128 250c0-14 12-26 28-26s28 12 28 26-12 26-28 26c-4 0-8-1-12-2l-12 8 2-11c-4-5-6-12-6-21Z"/>` +
    `<path d="M144 248h24M144 258h16"/>` +
    `<path d="M36 218c8-12 22-18 36-14M44 236c8-10 20-14 32-12"/>` +
    `<path d="M286 138v18M277 147h18"/>` +
    `<circle cx="28" cy="298" r="8"/><circle cx="304" cy="298" r="8"/><circle cx="164" cy="304" r="5"/>` +
    `</g></svg>`
  );
}

function buildFixtureHtml() {
  const map = {
    DOODLE: svgDataUrl(doodleSvg()),
    PHOTO: photoSvg(),
    AVATAR_YOU: avatarSvg("", "#64748b", "#1e293b"),
    AVATAR_MC: avatarSvg("MC", "#7c3aed", "#2563eb"),
    AVATAR_LO: avatarSvg("LO", "#f59e0b", "#ef4444"),
    AVATAR_SR: avatarSvg("SR", "#10b981", "#0ea5e9"),
    AVATAR_DT: avatarSvg("DT", "#ec4899", "#8b5cf6"),
    AVATAR_NW: avatarSvg("NW", "#14b8a6", "#6366f1"),
    AVATAR_EL: avatarSvg("EL", "#f97316", "#eab308"),
    AVATAR_AK: avatarSvg("AK", "#06b6d4", "#3b82f6"),
    AVATAR_WC: avatarSvg("WC", "#a855f7", "#ec4899"),
  };
  let html = readFileSync(join(HERE, "screenshot-fixture.html"), "utf8");
  html = html.replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => {
    if (!(key in map)) throw new Error(`unknown fixture placeholder: ${key}`);
    return map[key];
  });
  if (/\{\{[A-Z_]+\}\}/.test(html)) throw new Error("unreplaced fixture placeholder");
  return html;
}

/* ---- minimal CDP pipe client -------------------------------------------- */

class CdpPipe {
  constructor(child) {
    this.child = child;
    this.nextId = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.buffer = "";
    this.closed = false;
    this.writeStream = child.stdio[3];
    this.readStream = child.stdio[4];
    this.readStream.setEncoding("utf8");
    this.readStream.on("data", (chunk) => this.onData(chunk));
    this.readStream.on("error", (err) => this.close(err));
    this.readStream.on("end", () => this.close(new Error("browser debugging pipe closed")));
    this.writeStream.on("error", (err) => this.close(err));
  }

  onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf("\u0000")) >= 0) {
      const raw = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (!raw) continue;
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch (_) {
        continue;
      }
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
        else p.resolve(msg.result);
        continue;
      }
      if (msg.method) {
        const set = this.handlers.get(msg.method);
        if (!set) continue;
        for (const fn of Array.from(set)) {
          Promise.resolve()
            .then(() => fn(msg))
            .catch(() => {});
        }
      }
    }
  }

  send(method, params = {}, sessionId, timeoutMs = 30000) {
    if (this.closed) return Promise.reject(new Error(`CDP closed before ${method}`));
    const id = ++this.nextId;
    const payload = { id, method, params: params || {} };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolveSend, rejectSend) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) rejectSend(new Error(`${method}: timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveSend, reject: rejectSend, method, timer });
      try {
        this.writeStream.write(JSON.stringify(payload) + "\u0000");
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        rejectSend(err);
      }
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, new Set());
    this.handlers.get(method).add(fn);
    return () => {
      const set = this.handlers.get(method);
      if (set) set.delete(fn);
    };
  }

  close(err) {
    if (this.closed) return;
    this.closed = true;
    const error = err || new Error("browser debugging pipe closed");
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(error);
    }
  }
}

async function evaluate(client, sessionId, expression, opts = {}) {
  const params = {
    expression,
    awaitPromise: opts.awaitPromise !== false,
    returnByValue: opts.returnByValue !== false,
    userGesture: true,
  };
  if (opts.contextId) params.contextId = opts.contextId;
  const res = await client.send("Runtime.evaluate", params, sessionId);
  if (res.exceptionDetails) {
    const d = res.exceptionDetails;
    const detail =
      (d.exception && (d.exception.description || d.exception.value)) || d.text || "evaluation failed";
    throw new Error(String(detail));
  }
  const r = res.result;
  if (r && Object.prototype.hasOwnProperty.call(r, "value")) return r.value;
  if (r && r.type === "undefined") return undefined;
  return r ? r.unserializableValue || r.description || r.value : undefined;
}

async function waitFor(client, sessionId, expression, predicate, options = {}) {
  const timeout = options.timeout || 10000;
  const interval = options.interval || 80;
  const label = options.label || "condition";
  const contextId = options.contextId || undefined;
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try {
      const value = await evaluate(client, sessionId, expression, { contextId });
      if (predicate(value)) return value;
    } catch (err) {
      lastError = err;
    }
    if (Date.now() >= deadline) {
      let info = "";
      try {
        info = await evaluate(client, sessionId, `JSON.stringify({href: location.href, title: document.title, text: (document.body ? document.body.innerText : "").slice(0, 300)})`, { contextId });
      } catch (_) {}
      throw new Error(
        `timeout waiting for ${label}${lastError ? ` (last error: ${lastError.message})` : ""} ${info}`
      );
    }
    await sleep(interval);
  }
}

async function attachTarget(client, targetId) {
  const res = await client.send("Target.attachToTarget", { targetId, flatten: true });
  return res.sessionId;
}

async function openPage(client, url) {
  const { targetId } = await client.send("Target.createTarget", { url: "about:blank" });
  const sessionId = await attachTarget(client, targetId);
  await client.send("Page.enable", {}, sessionId);
  await client.send("Runtime.enable", {}, sessionId);
  if (url) await client.send("Page.navigate", { url }, sessionId);
  return { targetId, sessionId };
}

async function findExtensionId(client, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const { targetInfos } = await client.send("Target.getTargets");
    // Match only our own extension's targets: Chromium ships built-in
    // component extensions that share the chrome-extension:// scheme.
    for (const t of targetInfos || []) {
      const own = /^chrome-extension:\/\/([a-p]{32})\/src\/(?:background\/service-worker\.js|welcome\/|popup\/popup\.html)(?:[?#].*)?$/i.exec(
        t.url || ""
      );
      if (own) return { id: own[1], targets: targetInfos };
    }
    await sleep(150);
  }
  throw new Error("extension target not found (did the unpacked extension load?)");
}

async function closeTargetQuietly(client, targetId) {
  try {
    await client.send("Target.closeTarget", { targetId });
  } catch (_) {
    /* gone */
  }
}

function signalBrowserTree(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (_) {
      /* fall through */
    }
  }
  try {
    child.kill(signal);
  } catch (_) {
    /* gone */
  }
}

async function stopBrowser(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  signalBrowserTree(child, "SIGTERM");
  const killer = setTimeout(() => signalBrowserTree(child, "SIGKILL"), 3000);
  await Promise.race([exited, sleep(4000)]);
  clearTimeout(killer);
}

/* ---- settings used for each shot ---------------------------------------- */

const PURPLE_PALETTE = {
  bg: "#0e0614",
  surface: "#190c24",
  text: "#f0e6f9",
  accent: "#b366ff",
  bubbleOut: "#4d1f7a",
  bubbleIn: "#1b1126",
};

const UI_DEFAULTS = {
  compactList: false,
  widePanel: false,
  hideReadReceipts: false,
  blurMedia: false,
  blurChatList: false,
  privacyMode: false,
  autoBlurOnBlur: false,
  hideAvatars: false,
  fontSize: 0,
  messageSpacing: 0,
  bubbleWidth: 0,
};

function baseSettings(over = {}) {
  return {
    version: 1,
    dark: {
      enabled: false,
      palette: "oled",
      custom: { ...PURPLE_PALETTE },
      forceDarkTheme: true,
      blackBubbles: true,
      removeWallpaper: true,
      roundAvatars: true,
      ...(over.dark || {}),
    },
    deleted: {
      enabled: false,
      onlyIncoming: true,
      persistInSession: true,
      customPattern: "",
      maxCached: 2000,
      cacheMedia: true,
      ...(over.deleted || {}),
    },
    media: { maxFiles: 100, maxBytes: 104857600, maxAgeDays: 30, clearOnStartup: false, ...(over.media || {}) },
    backgrounds: {
      enabled: false,
      dim: 0.35,
      default: null,
      items: [],
      ...(over.backgrounds || {}),
    },
    ui: { ...UI_DEFAULTS, ...(over.ui || {}) },
    lastSeen: { enabled: false, ...(over.lastSeen || {}) },
    advanced: { debug: false },
  };
}

const BG_ITEM_ID = "bg-maya-1";

function screenshotsDefinition(bgPngDataUrl) {
  return [
    {
      name: "before",
      settings: baseSettings(),
      waitFor: `(() => !document.documentElement.classList.contains("wat-oled-dark") && !document.documentElement.classList.contains("wat-privacy-mode"))()`,
    },
    {
      name: "oled-dark",
      settings: baseSettings({
        dark: { enabled: true, palette: "oled", blackBubbles: false, removeWallpaper: true },
      }),
      waitFor: `document.documentElement.classList.contains("wat-oled-dark") && document.documentElement.classList.contains("dark")`,
    },
    {
      name: "custom-palette",
      settings: baseSettings({
        dark: { enabled: true, palette: "custom", custom: { ...PURPLE_PALETTE } },
      }),
      waitFor: `document.documentElement.classList.contains("wat-custom-palette") && document.documentElement.classList.contains("dark")`,
    },
    {
      name: "chat-background",
      settings: baseSettings({
        dark: { enabled: true, palette: "oled", blackBubbles: false, removeWallpaper: true },
        backgrounds: {
          enabled: true,
          dim: 0.2,
          default: null,
          items: [
            {
              id: BG_ITEM_ID,
              key: CHAT_JID,
              label: "Maya Chen",
              type: "image",
              value: "",
              fit: "cover",
              position: "center",
              blur: 0,
              brightness: 0.95,
              contrast: 1,
              saturate: 1.05,
              grayscale: 0,
              sharpen: 0,
              at: 1700000000000,
            },
          ],
        },
      }),
      local: { [`watBg:${BG_ITEM_ID}`]: bgPngDataUrl },
      waitFor: `(() => { const m = document.getElementById("main"); return m && m.getAttribute("data-wat-chat-bg") === "1" && !!m.style.getPropertyValue("--wat-bg-image"); })()`,
    },
    {
      name: "deleted-messages",
      settings: baseSettings({
        dark: { enabled: true, palette: "oled", blackBubbles: false },
        deleted: { enabled: true, onlyIncoming: true, cacheMedia: true },
      }),
      async prepare(client, waSession, waContext) {
        await waitFor(
          client,
          waSession,
          `window.WAT.deleted.cachedCount()`,
          (n) => Number(n) >= 6,
          { timeout: 6000, label: "deleted-message cache", contextId: waContext }
        );
        await evaluate(
          client,
          waSession,
          `(() => {
            const row = document.querySelector('[data-id="${DELETED_ID}"]');
            const text = row && row.querySelector(".text");
            if (!row || !text) return false;
            text.textContent = "This message was deleted";
            return true;
          })()`
        );
        await waitFor(
          client,
          waSession,
          `(() => {
            const block = document.querySelector('[data-wat-recovered]');
            const text = block && block.querySelector(".wat-recovered__text");
            const badge = document.querySelector("[data-wat-indicator] .wat-indicator__badge");
            return { text: text ? text.textContent : null, badge: badge ? badge.textContent : null };
          })()`,
          (v) => v && v.text === DELETED_ORIGINAL && v.badge === "1",
          { timeout: 6000, label: "deleted-message recovery" }
        );
      },
    },
    {
      name: "privacy-blur",
      settings: baseSettings({
        ui: { blurMedia: true, blurChatList: true },
      }),
      waitFor: `document.documentElement.classList.contains("wat-blur-media") && document.documentElement.classList.contains("wat-blur-chat-list")`,
    },
    {
      name: "layout-tweaks",
      settings: baseSettings({
        ui: {
          compactList: true,
          widePanel: true,
          hideReadReceipts: true,
          fontSize: 15,
          messageSpacing: 4,
          bubbleWidth: 78,
        },
      }),
      waitFor: `(() => { const c = document.documentElement.classList; return c.contains("wat-compact-list") && c.contains("wat-wide-panel") && c.contains("wat-no-read-receipts") && c.contains("wat-chat-font") && c.contains("wat-message-spacing") && c.contains("wat-bubble-width"); })()`,
    },
  ];
}

/* ---- main ---------------------------------------------------------------- */

async function main() {
  const browser = findBrowser(browserArg);
  if (!browser) {
    console.error("No Chromium/Chrome found. Set WAT_BROWSER or pass --browser <path>.");
    process.exit(1);
  }
  const magick = magickBinary();
  const fixtureHtml = buildFixtureHtml();
  mkdirSync(OUT_DIR, { recursive: true });

  const tmpRoot = mkdtempSync(join(tmpdir(), "wat-shots-"));
  const profileDir = join(tmpRoot, "profile");
  mkdirSync(profileDir);
  const rawDir = join(tmpRoot, "raw");
  mkdirSync(rawDir);

  // The extension only accepts raster data URLs for stored backgrounds.
  const bgPngDataUrl = rasterizeSvgToPngDataUrl(chatBackgroundSvg(), tmpRoot, magick);

  const launchArgs = [
    "--headless=new",
    "--remote-debugging-pipe",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--no-default-browser-check",
    "--password-store=basic",
    "--use-mock-keychain",
    "--hide-scrollbars",
    "--lang=en-US",
    "--force-color-profile=srgb",
    `--user-data-dir=${profileDir}`,
    `--disable-extensions-except=${ROOT}`,
    `--load-extension=${ROOT}`,
    "about:blank",
  ];

  let child = null;
  let client = null;
  try {
    console.log(`make-screenshots — ${browser}`);
    child = spawn(browser, launchArgs, {
      stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    if (child.stderr) child.stderr.on("data", () => {});
    await new Promise((res, rej) => {
      child.once("spawn", res);
      child.once("error", rej);
    });
    client = new CdpPipe(child);
    child.on("exit", (code, signal) => {
      if (client) client.close(new Error(`browser exited (code=${code}, signal=${signal})`));
    });

    const contexts = new Map();
    client.on("Runtime.executionContextCreated", (msg) => {
      const sid = msg.sessionId;
      const ctx = msg.params && msg.params.context;
      if (!sid || !ctx) return;
      if (!contexts.has(sid)) contexts.set(sid, []);
      contexts.get(sid).push(ctx);
    });
    client.on("Runtime.executionContextsCleared", (msg) => {
      if (msg.sessionId) contexts.delete(msg.sessionId);
    });
    const waitIsolatedContext = async (sid, id) => {
      const deadline = Date.now() + 10000;
      for (;;) {
        const found = (contexts.get(sid) || []).find(
          (ctx) =>
            ctx.auxData &&
            ctx.auxData.type === "isolated" &&
            String(ctx.origin || "").replace(/\/$/, "") === `chrome-extension://${id}`
        );
        if (found) return found.id;
        if (Date.now() >= deadline) throw new Error("extension isolated world not found on fixture page");
        await sleep(50);
      }
    };

    const { id: extensionId, targets } = await findExtensionId(client);
    for (const t of targets || []) {
      if (t.type === "page" && String(t.url || "").startsWith(`chrome-extension://${extensionId}/src/welcome/`)) {
        await closeTargetQuietly(client, t.targetId);
      }
    }

    /* Wake the extension once on its own page so content-script registration
       and the service worker are fully ready before the fixture loads. */
    const warm = await openPage(client, `chrome-extension://${extensionId}/src/popup/popup.html`);
    await waitFor(client, warm.sessionId, `!!document.getElementById("quick-recovery")`, Boolean, {
      timeout: 15000,
      label: "extension popup warm-up",
    });
    await closeTargetQuietly(client, warm.targetId);

    /* ---- fake WhatsApp page -------------------------------------------- */

    const wa = await openPage(client, null);
    const waSession = wa.sessionId;
    await client.send(
      "Emulation.setDeviceMetricsOverride",
      { width: PAGE_W, height: PAGE_H, deviceScaleFactor: DPR, mobile: false },
      waSession
    );

    const offFetch = client.on("Fetch.requestPaused", async (msg) => {
      if (msg.sessionId !== waSession) return;
      const p = msg.params || {};
      const requestId = p.requestId;
      if (!requestId) return;
      try {
        const isDocument = p.resourceType === "Document";
        await client.send(
          "Fetch.fulfillRequest",
          {
            requestId,
            responseCode: isDocument ? 200 : 404,
            responseHeaders: isDocument
              ? [
                  { name: "Content-Type", value: "text/html; charset=utf-8" },
                  { name: "Cache-Control", value: "no-store" },
                ]
              : [{ name: "Content-Type", value: "text/plain" }],
            body: Buffer.from(isDocument ? fixtureHtml : "", "utf8").toString("base64"),
          },
          waSession
        );
      } catch (_) {
        try {
          await client.send("Fetch.continueRequest", { requestId }, waSession);
        } catch (_) {
          /* gone */
        }
      }
    });
    await client.send(
      "Fetch.enable",
      { patterns: [{ urlPattern: "https://web.whatsapp.com/*", requestStage: "Request" }] },
      waSession
    );

    const nav = await client.send("Page.navigate", { url: FIXTURE_URL }, waSession);
    if (nav && nav.errorText) throw new Error(`fixture navigation failed: ${nav.errorText}`);
    let waContext = await waitIsolatedContext(waSession, extensionId);

    const bootWait = () =>
      waitFor(
        client,
        waSession,
        `(() => {
          const root = document.documentElement;
          return !!(root && root.getAttribute("data-wat-build") && window.WAT && window.WAT.features && window.WAT.features.getSettings());
        })()`,
        Boolean,
        { timeout: 15000, label: "content script boot", contextId: waContext }
      );

    await bootWait();

    const setStorage = async (settings, local) => {
      const payload = JSON.stringify({ settings, local: local || {} });
      await evaluate(
        client,
        waSession,
        `(async () => {
          const p = ${payload};
          await chrome.storage.sync.clear();
          await chrome.storage.sync.set({ settings: p.settings });
          await chrome.storage.local.clear();
          const keys = Object.keys(p.local);
          if (keys.length) await chrome.storage.local.set(p.local);
          return true;
        })()`,
        { contextId: waContext }
      );
    };

    const reloadFixture = async () => {
      await client.send("Page.reload", { ignoreCache: true }, waSession);
      await sleep(80);
      waContext = await waitIsolatedContext(waSession, extensionId);
      await bootWait();
    };

    const settlePage = async () => {
      await evaluate(
        client,
        waSession,
        `(async () => {
          if (document.fonts && document.fonts.ready) await document.fonts.ready;
          await Promise.all(Array.from(document.images).map((img) =>
            img.complete ? true : new Promise((resolve) => { img.onload = img.onerror = () => resolve(true); })
          ));
          await new Promise((r) => setTimeout(r, 420));
          return true;
        })()`
      );
    };

    const saveShot = async (sessionId, name, width, height, resizeTo) => {
      const shot = await client.send(
        "Page.captureScreenshot",
        { format: "png", fromSurface: true, captureBeyondViewport: false },
        sessionId
      );
      const rawPath = join(rawDir, `${name}.png`);
      writeFileSync(rawPath, Buffer.from(shot.data, "base64"));
      const outPath = join(OUT_DIR, `${name}.png`);
      if (magick && resizeTo) {
        const res = spawnSync(
          magick,
          [rawPath, "-resize", `${resizeTo[0]}x${resizeTo[1]}`, "-strip", "-define", "png:compression-level=9", outPath],
          { encoding: "utf8" }
        );
        if (res.status !== 0) throw new Error(`magick failed for ${name}: ${res.stderr || res.error}`);
      } else {
        writeFileSync(outPath, readFileSync(rawPath));
      }
      const size = statSync(outPath).size;
      console.log(`  wrote docs/screenshots/${name}.png (${Math.round(size / 1024)} KiB)`);
    };

    for (const shot of screenshotsDefinition(bgPngDataUrl)) {
      console.log(`- ${shot.name}`);
      await setStorage(shot.settings, shot.local);
      await reloadFixture();
      if (shot.waitFor) {
        await waitFor(client, waSession, shot.waitFor, Boolean, {
          timeout: 8000,
          label: `${shot.name} state`,
        });
      }
      if (shot.prepare) await shot.prepare(client, waSession, waContext);
      await settlePage();
      await saveShot(waSession, shot.name, PAGE_W, PAGE_H, [PAGE_W, PAGE_H]);
    }

    /* ---- real extension popup ------------------------------------------ */

    console.log("- popup");
    const popupSettings = baseSettings({
      dark: { enabled: true, palette: "oled", blackBubbles: true, removeWallpaper: true },
      deleted: { enabled: true },
      backgrounds: { enabled: true, dim: 0.25, default: null, items: [] },
    });
    await setStorage(popupSettings, {});
    await reloadFixture();
    await settlePage();

    const popup = await openPage(
      client,
      `chrome-extension://${extensionId}/src/popup/popup.html?standalone=1`
    );
    const popupSession = popup.sessionId;
    await client.send(
      "Emulation.setDeviceMetricsOverride",
      { width: 372, height: 620, deviceScaleFactor: DPR, mobile: false },
      popupSession
    );
    await client.send(
      "Emulation.setEmulatedMedia",
      { features: [{ name: "prefers-color-scheme", value: "dark" }] },
      popupSession
    );
    await client.send("Page.reload", { ignoreCache: true }, popupSession);
    await waitFor(
      client,
      popupSession,
      `(() => {
        const st = document.getElementById("wa-status");
        const q = document.getElementById("quick-recovery");
        const ver = document.getElementById("version");
        return {
          ready: !!(st && q && ver && ver.textContent.trim().length > 1),
          ok: !!(st && st.classList.contains("ok")),
          status: st ? st.textContent.trim() : "",
          version: ver ? ver.textContent.trim() : "",
        };
      })()`,
      (v) => v && v.ready && v.ok,
      { timeout: 15000, label: "popup ready" }
    );
    await evaluate(
      client,
      popupSession,
      `(async () => {
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
        await new Promise((r) => setTimeout(r, 350));
        return true;
      })()`
    );
    const popupInfo = await evaluate(
      client,
      popupSession,
      `(() => ({ status: document.getElementById("wa-status").textContent.trim(), version: document.getElementById("version").textContent.trim(), quick: document.getElementById("quick-recovery").getAttribute("aria-pressed") }))()`
    );
    console.log(`  popup: ${popupInfo.status} / ${popupInfo.version} / recovery=${popupInfo.quick}`);
    await saveShot(popupSession, "popup", 372, 620, null);

    offFetch();
    await client.send("Fetch.disable", {}, waSession).catch(() => {});
    console.log("done.");
  } finally {
    if (client) client.close(new Error("shutdown"));
    await stopBrowser(child);
    try {
      rmSync(tmpRoot, { recursive: true, force: true });
    } catch (_) {
      /* best effort */
    }
  }
}

function rasterizeSvgToPngDataUrl(svg, tmpRoot, magick) {
  if (!magick) throw new Error("ImageMagick (magick/convert) is required to rasterize the demo background image");
  const svgPath = join(tmpRoot, "background.svg");
  const pngPath = join(tmpRoot, "background.png");
  writeFileSync(svgPath, svg);
  const res = spawnSync(magick, [svgPath, "-resize", "1600x1000!", `PNG32:${pngPath}`], {
    encoding: "utf8",
  });
  if (res.status !== 0 || !existsSync(pngPath)) {
    throw new Error(`failed to rasterize background SVG: ${res.stderr || res.error || "unknown error"}`);
  }
  return `data:image/png;base64,${readFileSync(pngPath).toString("base64")}`;
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
