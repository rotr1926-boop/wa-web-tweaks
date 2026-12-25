/**
 * Real-browser smoke test.
 *
 *   node tools/browser-smoke.mjs
 *   node tools/browser-smoke.mjs --require-browser
 *   WAT_BROWSER=/path/to/chromium node tools/browser-smoke.mjs
 *
 * Launches a local Chromium/Chrome with the unpacked extension, drives it over
 * `--remote-debugging-pipe` (Node built-ins only, no WebSocket or npm packages),
 * and checks the pieces the unit suites cannot: real extension APIs and storage,
 * content-script injection, computed CSS, popup controls, the service-worker
 * media store and a basic deleted-message recovery round trip.
 *
 * `https://web.whatsapp.com/*` is fulfilled locally via CDP Fetch interception,
 * so no network request is made and no WhatsApp account is needed. The browser
 * profile is temporary and removed on exit.
 *
 * No Chromium/Chrome found is a clean skip (exit 0), unless --require-browser is
 * passed. Node >= 18.
 */
import { spawn } from "node:child_process";
import {
  accessSync,
  constants,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(
    "Usage: node tools/browser-smoke.mjs [--require-browser] [--browser <path>]\n" +
      "Env: WAT_BROWSER, CHROME_BIN, CHROMIUM_BIN"
  );
  process.exit(0);
}
const requireBrowser = args.includes("--require-browser");
let browserArg = process.env.WAT_BROWSER || process.env.CHROME_BIN || process.env.CHROMIUM_BIN || "";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--browser") {
    browserArg = args[i + 1] || "";
    if (!browserArg) {
      console.error("--browser needs a path");
      process.exit(2);
    }
  } else if (args[i].startsWith("--browser=")) {
    browserArg = args[i].slice("--browser=".length);
  }
}

let failed = 0;
function format(value) {
  let text;
  try {
    text = typeof value === "string" ? JSON.stringify(value) : JSON.stringify(value);
  } catch (_) {
    text = String(value);
  }
  if (text === undefined) text = String(value);
  return text.length > 240 ? text.slice(0, 237) + "…" : text;
}
function check(name, got, want) {
  const ok = isDeepStrictEqual(got, want);
  if (!ok) failed++;
  console.log(
    `${ok ? "pass" : "FAIL"}  ${name.padEnd(52)} ${
      ok ? format(got) : `${format(got)} (want ${format(want)})`
    }`
  );
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function isExecutable(file) {
  try {
    return statSync(file).isFile() && (accessSync(file, constants.X_OK), true);
  } catch (_) {
    return false;
  }
}

function resolveBrowser(explicit) {
  if (explicit) return isExecutable(explicit) ? explicit : null;
  const names = [
    "google-chrome-stable",
    "google-chrome",
    "chromium",
    "chromium-browser",
    "chrome",
  ];
  const absolute = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/snap/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ];
  for (const path of absolute) {
    if (isExecutable(path)) return path;
  }
  for (const dir of String(process.env.PATH || "").split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const found = join(dir, name);
      if (isExecutable(found)) return found;
    }
  }
  return null;
}

/* ---- minimal CDP pipe client --------------------------------------------- */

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
        if (msg.error) {
          p.reject(new Error(`${p.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
        } else {
          p.resolve(msg.result);
        }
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
  /* Content scripts live in an isolated world; the main world cannot see
     window.WAT. Pass the extension world's execution context for page checks. */
  if (opts.contextId) params.contextId = opts.contextId;
  const res = await client.send("Runtime.evaluate", params, sessionId);
  if (res.exceptionDetails) {
    const d = res.exceptionDetails;
    const detail =
      (d.exception && (d.exception.description || d.exception.value)) ||
      d.text ||
      "evaluation failed";
    throw new Error(String(detail));
  }
  const r = res.result;
  if (opts.returnByValue === false) return r;
  if (r && Object.prototype.hasOwnProperty.call(r, "value")) return r.value;
  if (r && r.type === "undefined") return undefined;
  return r ? r.unserializableValue || r.description || r.value : undefined;
}

async function waitFor(client, sessionId, expression, predicate, options = {}) {
  const timeout = options.timeout || 10000;
  const interval = options.interval || 100;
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
      let pageInfo = "";
      let hint = "";
      try {
        const info = await evaluate(
          client,
          sessionId,
          `(() => ({
            url: location.href,
            title: document.title,
            body: document.body ? document.body.innerText.slice(0, 200) : ""
          }))()`,
          { contextId }
        );
        pageInfo = ` (page: ${format(info)})`;
        if (info && String(info.url || "").startsWith("chrome-error://")) {
          hint =
            " — the extension page failed to load; branded Google Chrome builds block " +
            "--load-extension, so use Chromium or Chrome for Testing";
        }
      } catch (_) {
        /* diagnostics are best-effort */
      }
      throw new Error(
        `timeout waiting for ${label}${lastError ? ` (last error: ${lastError.message})` : ""}${pageInfo}${hint}`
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
  if (url && url !== "about:blank") {
    await client.send("Page.navigate", { url }, sessionId);
  }
  return { targetId, sessionId };
}

async function findExtensionId(client, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const { targetInfos } = await client.send("Target.getTargets");
    for (const t of targetInfos || []) {
      if (/^chrome-extension:\/\/[a-p]{32}\/src\/background\/service-worker\.js/i.test(t.url || "")) {
        const m = /^chrome-extension:\/\/([a-p]{32})\//i.exec(t.url);
        if (m) return { id: m[1], targets: targetInfos };
      }
    }
    for (const t of targetInfos || []) {
      const m = /^chrome-extension:\/\/([a-p]{32})\//i.exec(t.url || "");
      if (m) return { id: m[1], targets: targetInfos };
    }
    await sleep(150);
  }
  throw new Error("extension target not found (did the unpacked extension load?)");
}

async function closeTargetQuietly(client, targetId) {
  try {
    await client.send("Target.closeTarget", { targetId });
  } catch (_) {
    /* already gone */
  }
}

function signalBrowserTree(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  /* On POSIX the browser runs in its own process group; signal the whole group
     so helper processes cannot outlive the browser and keep writing to the
     temporary profile while it is being removed. */
  if (process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (_) {
      /* fall through to signalling just the child */
    }
  }
  try {
    child.kill(signal);
  } catch (_) {
    /* already gone */
  }
}

async function stopBrowser(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  signalBrowserTree(child, "SIGTERM");
  const killer = setTimeout(() => signalBrowserTree(child, "SIGKILL"), 3000);
  await Promise.race([exited, sleep(4000)]);
  clearTimeout(killer);
}

/* ---- fixture DOM ---------------------------------------------------------- */

const FIXTURE_URL = "https://web.whatsapp.com/";
const CHAT_JID = "15551234567@c.us";
const MSG_A = `false_${CHAT_JID}_SMOKE_A`;
const MSG_B = `false_${CHAT_JID}_SMOKE_B`;
const MSG_C = `false_${CHAT_JID}_SMOKE_C`;
const DELETED_TEXT = "second message to delete";

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>WA Web Tweaks smoke fixture</title>
    <link rel="icon" href="data:," />
  </head>
  <body>
    <div id="app" style="display: flex; width: 100%; height: 100vh">
      <!-- 2026 WhatsApp shell: a sidebar pane (30%, max 566px) wrapping #side
           and the virtualized FlatList inside #pane-side. -->
      <div
        id="chatlist-pane"
        style="flex: 0 0 30%; width: 30%; max-width: 566px; min-width: 265px"
      >
        <div id="side" style="height: 100%">
          <div id="pane-side" aria-label="Chat list" style="position: relative; height: 100%">
            <div data-testid="chat-list" role="grid">
              <div
                id="chat-row-1"
                data-testid="list-item-0"
                role="row"
                style="position: absolute; top: 0; left: 0; width: 100%; height: 72px; transform: translateY(0px)"
              >
                <div data-testid="cell-frame-container">
                  <div
                    class="avatar-wrap"
                    id="chat-avatar-wrap"
                    style="--x-width: 49px; --x-height: 49px; width: var(--x-width); height: var(--x-height)"
                  >
                    <!-- Squircle avatars nest a 100% div around the img; the
                         compact rule must resize only the outer wrapper. -->
                    <div class="avatar-inner" style="width: 100%; height: 100%">
                      <!-- Real WhatsApp locks the img to the original px size
                           via the variables; compact CSS must make it fill. -->
                      <img
                        id="chat-avatar"
                        alt="Bob"
                        style="width: var(--x-width); height: var(--x-height); object-fit: cover; display: block"
                        src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
                      />
                    </div>
                  </div>
                  <span data-testid="cell-frame-title">Bob</span>
                </div>
              </div>
              <div
                id="chat-row-2"
                data-testid="list-item-1"
                role="row"
                style="position: absolute; top: 0; left: 0; width: 100%; height: 72px; transform: translateY(72px)"
              >
                <div data-testid="cell-frame-container">
                  <span data-testid="cell-frame-title">Carol</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div id="grid">
        <div id="main" data-testid="conversation-panel-wrapper" data-chat-theme="default">
          <header>
            <div data-testid="conversation-header-avatar">
              <img
                id="header-avatar"
                alt="Alice"
                src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
              />
            </div>
            <div data-testid="conversation-info-header-chat-title"><h1>Alice</h1></div>
            <div class="controls">
              <button type="button" class="wa-btn">search</button>
              <button type="button" class="wa-btn">menu</button>
            </div>
          </header>
          <!-- WhatsApp stacks its own wallpaper layers inside #main. The
               conversation-background-* element is only the masked doodle
               overlay (inline mask-image + low opacity), exactly as the real
               client renders it; stock wallpaper image layers sit beside it. -->
          <div
            id="stock-wallpaper"
            data-testid="stock-wallpaper-image"
            style="background-image: linear-gradient(#444444, #222222)"
          ></div>
          <div
            id="chat-wallpaper"
            data-testid="conversation-background-default_chat_wallpaper"
            style="opacity: 0.1; -webkit-mask-image: url('data:image/svg+xml;base64,PHN2Zy8+'); mask-image: url('data:image/svg+xml;base64,PHN2Zy8+')"
          ></div>
          <div
            id="chat-wallpaper-2"
            data-testid="conversation-background-solid_color_layer"
            style="background-color: #bada55"
          ></div>
          <div id="message-log" role="log">
            <div data-id="${MSG_A}" class="message-row">
              <div class="message-in">
                <div class="copyable-text"><span class="text">first kept message</span></div>
              </div>
            </div>
            <div data-id="${MSG_B}" class="message-row">
              <div class="message-in">
                <div class="copyable-text"><span class="text">${DELETED_TEXT}</span></div>
              </div>
            </div>
            <div data-id="${MSG_C}" class="message-row">
              <div class="message-in">
                <div class="copyable-text"><span class="text">third message after it</span></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </body>
</html>`;

const POPUP_READY = `(() => {
  if (window.__watSmokeStale) return false;
  if (document.readyState !== "complete") return false;
  const quick = document.getElementById("quick-recovery");
  const bgStatus = document.getElementById("bg-status");
  const mediaStats = document.getElementById("media-stats");
  return !!(
    quick &&
    bgStatus &&
    !bgStatus.hidden &&
    mediaStats &&
    mediaStats.textContent.trim().length > 0
  );
})()`;

const GET_SETTINGS = `(async () => {
  const got = await chrome.storage.sync.get("settings");
  return got.settings || null;
})()`;

async function getSettings(client, sessionId) {
  return evaluate(client, sessionId, GET_SETTINGS);
}

async function waitStorage(client, sessionId, predicate, label, timeout = 6000) {
  const deadline = Date.now() + timeout;
  let last = null;
  for (;;) {
    try {
      last = await getSettings(client, sessionId);
      if (last && predicate(last)) return last;
    } catch (_) {
      /* popup may be busy writing */
    }
    if (Date.now() >= deadline) {
      throw new Error(`timeout waiting for ${label} (last settings: ${format(last)})`);
    }
    await sleep(80);
  }
}

async function main() {
  const explicit = Boolean(browserArg);
  const browser = resolveBrowser(browserArg);
  if (!browser) {
    if (explicit) {
      console.error(`FAIL  browser smoke: executable not found: ${browserArg}`);
      failed++;
      process.exitCode = 1;
      return;
    }
    console.log(
      "SKIP  browser smoke: no Chromium/Chrome found " +
        "(set WAT_BROWSER or pass --browser; use --require-browser to make this fail)"
    );
    if (requireBrowser) process.exitCode = 1;
    return;
  }

  const profileDir = mkdtempSync(join(tmpdir(), "wat-smoke-"));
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
    `--user-data-dir=${profileDir}`,
    `--disable-extensions-except=${ROOT}`,
    `--load-extension=${ROOT}`,
    "about:blank",
  ];

  let child = null;
  let client = null;
  let stderrTail = "";
  try {
    console.log(`Real-browser smoke — ${browser}`);
    child = spawn(browser, launchArgs, {
      stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    if (child.stderr) {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        stderrTail = (stderrTail + chunk).slice(-8000);
      });
    }
    const spawnError = new Promise((_, reject) => {
      child.once("error", (err) => reject(err));
    });
    spawnError.catch(() => {});
    await new Promise((resolveSpawn, rejectSpawn) => {
      child.once("spawn", resolveSpawn);
      child.once("error", rejectSpawn);
    });
    client = new CdpPipe(child);
    child.on("exit", (code, signal) => {
      if (client) client.close(new Error(`browser exited (code=${code}, signal=${signal})`));
    });

    /* Track JavaScript execution contexts per attached page so content-script
       checks can run inside the extension's isolated world. */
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
        if (Date.now() >= deadline) {
          throw new Error("extension isolated world not found on fixture page");
        }
        await sleep(50);
      }
    };

    const version = await client.send("Browser.getVersion");
    check("browser: launched", Boolean(version && version.product), true);

    const { id: extensionId, targets } = await findExtensionId(client);
    check("extension: loaded with 32-char id", /^[a-p]{32}$/.test(extensionId), true);

    // The install handler may open the welcome page; it is not under test.
    for (const t of targets || []) {
      if (t.type === "page" && String(t.url || "").startsWith(`chrome-extension://${extensionId}/src/welcome/`)) {
        await closeTargetQuietly(client, t.targetId);
      }
    }

    /* ---- popup: load, controls, persistence ----------------------------- */

    const popup = await openPage(
      client,
      `chrome-extension://${extensionId}/src/popup/popup.html`
    );
    const popupSession = popup.sessionId;
    await waitFor(client, popupSession, POPUP_READY, Boolean, {
      timeout: 15000,
      label: "popup init",
    });

    const popupInfo = await evaluate(
      client,
      popupSession,
      `(() => ({
        version: chrome.runtime.getManifest().version,
        controls: [
          '[data-setting="ui.privacyMode"]',
          '[data-setting="ui.autoBlurOnBlur"]',
          '[data-setting="ui.messageSpacing"]',
          '[data-setting="ui.bubbleWidth"]',
          '[data-setting="media.maxAgeDays"]',
          '[data-setting="backgrounds.dim"]',
          '#palette-select',
          '#palette-custom',
          '[data-palette-preset="red"]',
          '[data-setting="dark.custom.accent"]',
          '#bg-default-type',
          '#bg-default-color',
          '#bg-default-position',
          '#bg-default-blur',
          '#btn-default-bg-save',
          '#settings-search',
          '#bg-position',
          '#bg-sharpen',
          '#quick-recovery'
        ].every((sel) => !!document.querySelector(sel)),
        bodyError: /^\\s*Error:/.test(document.body.textContent || "")
      }))()`
    );
    check("popup: manifest version exposed", popupInfo.version, manifest.version);
    check("popup: expected controls present", popupInfo.controls, true);
    check("popup: initialized without error", popupInfo.bodyError, false);

    // Settings search: filters rows/groups, reveals mode-hidden matches,
    // clears back to the full list and reports empty states.
    const searchInfo = await evaluate(
      client,
      popupSession,
      `(() => {
        const input = document.querySelector("#settings-search");
        const setQuery = (q) => {
          input.value = q;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        };
        const visibleGroups = () =>
          Array.from(document.querySelectorAll("section.group"))
            .filter((g) => !g.classList.contains("search-hidden"))
            .map((g) => (g.querySelector(".group__title").textContent || "").trim());
        const visibleRows = () =>
          Array.from(document.querySelectorAll("section.group .row"))
            .filter((r) => !r.classList.contains("search-hidden") && !r.hidden)
            .map((r) => ((r.querySelector(".row__name") || r).textContent || "").trim());

        setQuery("sharpness");
        const sharp = {
          groups: visibleGroups(),
          rows: visibleRows(),
          quickHidden: document.querySelector("#quick-recovery").hidden,
          emptyHidden: document.querySelector("#settings-search-empty").hidden,
          clearShown: !document.querySelector("#settings-search-clear").hidden
        };
        setQuery("export");
        const exp = { groups: visibleGroups() };
        setQuery("");
        const reset = {
          hiddenGroups: Array.from(document.querySelectorAll("section.group")).filter((g) =>
            g.classList.contains("search-hidden")
          ).length,
          quickHidden: document.querySelector("#quick-recovery").hidden,
          fxHidden: document.querySelector("#bg-default-editor .fx").hidden,
          clearHidden: document.querySelector("#settings-search-clear").hidden
        };
        setQuery("radius");
        document.querySelector("#settings-search-clear").click();
        const cleared = {
          value: input.value,
          hiddenGroups: Array.from(document.querySelectorAll("section.group")).filter((g) =>
            g.classList.contains("search-hidden")
          ).length
        };
        setQuery("zzz-no-such-setting");
        const none = {
          emptyHidden: document.querySelector("#settings-search-empty").hidden,
          groups: visibleGroups()
        };
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return { sharp, exp, reset, cleared, none };
      })()`
    );
    check(
      "popup search: finds mode-hidden setting and filters groups",
      {
        groups: searchInfo.sharp.groups,
        hasSharpness: searchInfo.sharp.rows.includes("Sharpness"),
        quickHidden: searchInfo.sharp.quickHidden,
        emptyHidden: searchInfo.sharp.emptyHidden,
        clearShown: searchInfo.sharp.clearShown,
      },
      {
        groups: ["Chat wallpaper"],
        hasSharpness: true,
        quickHidden: true,
        emptyHidden: true,
        clearShown: true,
      }
    );
    check(
      "popup search: matches action labels, clears and reports empty",
      {
        exportGroups: searchInfo.exp.groups,
        reset: searchInfo.reset,
        cleared: searchInfo.cleared,
        none: searchInfo.none,
      },
      {
        exportGroups: ["Advanced"],
        reset: { hiddenGroups: 0, quickHidden: false, fxHidden: true, clearHidden: true },
        cleared: { value: "", hiddenGroups: 0 },
        none: { emptyHidden: false, groups: [] },
      }
    );

    // Custom dark palette: switch to custom, verify the section shows and
    // Pure black bubbles hides, apply the Red preset and edit one picker.
    await evaluate(
      client,
      popupSession,
      `(() => {
        const sel = document.querySelector("#palette-select");
        sel.value = "custom";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`
    );
    await waitStorage(client, popupSession, (s) => s.dark && s.dark.palette === "custom", "dark.palette");
    const paletteUi = await evaluate(
      client,
      popupSession,
      `(() => ({
        customVisible: !document.querySelector("#palette-custom").hidden,
        blackBubblesHidden: document.querySelector("#row-black-bubbles").hidden,
        presets: Array.from(document.querySelectorAll("[data-palette-preset]")).map(
          (b) => b.dataset.palettePreset
        )
      }))()`
    );
    check("popup palette: custom section shown, black-bubbles row hidden", paletteUi, {
      customVisible: true,
      blackBubblesHidden: true,
      presets: ["red", "blue", "purple", "amber", "green"],
    });
    await evaluate(
      client,
      popupSession,
      `(() => { document.querySelector('[data-palette-preset="red"]').click(); return true; })()`
    );
    const redStored = await waitStorage(
      client,
      popupSession,
      (s) =>
        s.dark &&
        s.dark.custom &&
        s.dark.custom.accent === "#ff4d4d" &&
        s.dark.custom.bubbleOut === "#7a1f1f" &&
        s.dark.custom.bg === "#120606",
      "red palette preset"
    );
    const redInputs = await evaluate(
      client,
      popupSession,
      `(() => ({
        accent: document.querySelector('[data-setting="dark.custom.accent"]').value,
        bubbleOut: document.querySelector('[data-setting="dark.custom.bubbleOut"]').value,
        text: document.querySelector('[data-setting="dark.custom.text"]').value
      }))()`
    );
    check(
      "popup palette: red preset stored and reflected in colour pickers",
      { stored: redStored.dark.custom, inputs: redInputs },
      {
        stored: {
          bg: "#120606",
          surface: "#1f0b0b",
          text: "#f5e8e8",
          accent: "#ff4d4d",
          bubbleOut: "#7a1f1f",
          bubbleIn: "#1a1111",
        },
        inputs: { accent: "#ff4d4d", bubbleOut: "#7a1f1f", text: "#f5e8e8" },
      }
    );
    await evaluate(
      client,
      popupSession,
      `(() => {
        const el = document.querySelector('[data-setting="dark.custom.accent"]');
        el.value = "#00e5ff";
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`
    );
    await waitStorage(
      client,
      popupSession,
      (s) => s.dark && s.dark.custom && s.dark.custom.accent === "#00e5ff",
      "custom accent picker"
    );
    await evaluate(
      client,
      popupSession,
      `(() => { document.querySelector('[data-palette-preset="red"]').click(); return true; })()`
    );
    await waitStorage(
      client,
      popupSession,
      (s) => s.dark && s.dark.custom && s.dark.custom.accent === "#ff4d4d",
      "red preset restored"
    );
    check("popup palette: colour picker writes custom palette", true, true);

    // Privacy mode + auto blur checkboxes.
    await evaluate(
      client,
      popupSession,
      `(() => { document.querySelector('[data-setting="ui.privacyMode"]').click(); return true; })()`
    );
    await waitStorage(client, popupSession, (s) => s.ui && s.ui.privacyMode === true, "ui.privacyMode");
    await evaluate(
      client,
      popupSession,
      `(() => { document.querySelector('[data-setting="ui.autoBlurOnBlur"]').click(); return true; })()`
    );
    await waitStorage(
      client,
      popupSession,
      (s) => s.ui && s.ui.autoBlurOnBlur === true,
      "ui.autoBlurOnBlur"
    );
    // Layout: compact chat list + hide profile photos.
    await evaluate(
      client,
      popupSession,
      `(() => { document.querySelector('[data-setting="ui.compactList"]').click(); return true; })()`
    );
    await waitStorage(client, popupSession, (s) => s.ui && s.ui.compactList === true, "ui.compactList");
    await evaluate(
      client,
      popupSession,
      `(() => { document.querySelector('[data-setting="ui.hideAvatars"]').click(); return true; })()`
    );
    await waitStorage(client, popupSession, (s) => s.ui && s.ui.hideAvatars === true, "ui.hideAvatars");
    await evaluate(
      client,
      popupSession,
      `(() => { document.querySelector('[data-setting="ui.widePanel"]').click(); return true; })()`
    );
    await waitStorage(client, popupSession, (s) => s.ui && s.ui.widePanel === true, "ui.widePanel");
    // Conversation density controls.
    await evaluate(
      client,
      popupSession,
      `(() => {
        const el = document.querySelector('[data-setting="ui.messageSpacing"]');
        el.value = "8";
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`
    );
    await waitStorage(client, popupSession, (s) => s.ui && s.ui.messageSpacing === 8, "ui.messageSpacing");
    await evaluate(
      client,
      popupSession,
      `(() => {
        const el = document.querySelector('[data-setting="ui.bubbleWidth"]');
        el.value = "75";
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`
    );
    await waitStorage(client, popupSession, (s) => s.ui && s.ui.bubbleWidth === 75, "ui.bubbleWidth");
    // Media cache limit control (also triggers a worker prune message).
    await evaluate(
      client,
      popupSession,
      `(() => {
        const el = document.querySelector('[data-setting="media.maxAgeDays"]');
        el.value = "7";
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`
    );
    await waitStorage(client, popupSession, (s) => s.media && s.media.maxAgeDays === 7, "media.maxAgeDays");

    // Global default background via the popup editor.
    await evaluate(
      client,
      popupSession,
      `(() => {
        const type = document.querySelector("#bg-default-type");
        type.value = "color";
        type.dispatchEvent(new Event("change", { bubbles: true }));
        const color = document.querySelector("#bg-default-color");
        color.value = "#123456";
        color.dispatchEvent(new Event("change", { bubbles: true }));
        document.querySelector("#btn-default-bg-save").click();
        return true;
      })()`
    );
    await waitStorage(
      client,
      popupSession,
      (s) =>
        s.backgrounds &&
        s.backgrounds.default &&
        s.backgrounds.default.type === "color" &&
        s.backgrounds.default.value === "#123456",
      "backgrounds.default"
    );

    // Deleted-message recovery enabled from the one-click quick switch.
    await evaluate(
      client,
      popupSession,
      `(() => { document.querySelector("#quick-recovery").click(); return true; })()`
    );
    await waitStorage(client, popupSession, (s) => s.deleted && s.deleted.enabled === true, "deleted.enabled");
    await waitFor(
      client,
      popupSession,
      `document.querySelector("#quick-recovery").getAttribute("aria-pressed")`,
      (v) => v === "true",
      { timeout: 3000, label: "quick recovery state" }
    );

    const stored = await getSettings(client, popupSession);
    check(
      "popup: settings written to chrome.storage.sync",
      {
        privacyMode: stored.ui.privacyMode,
        autoBlurOnBlur: stored.ui.autoBlurOnBlur,
        compactList: stored.ui.compactList,
        hideAvatars: stored.ui.hideAvatars,
        messageSpacing: stored.ui.messageSpacing,
        bubbleWidth: stored.ui.bubbleWidth,
        maxAgeDays: stored.media.maxAgeDays,
        defaultBg: stored.backgrounds.default
          ? [stored.backgrounds.default.id, stored.backgrounds.default.type, stored.backgrounds.default.value]
          : null,
        deleted: stored.deleted.enabled,
      },
      {
        privacyMode: true,
        autoBlurOnBlur: true,
        compactList: true,
        hideAvatars: true,
        messageSpacing: 8,
        bubbleWidth: 75,
        maxAgeDays: 7,
        defaultBg: ["default", "color", "#123456"],
        deleted: true,
      }
    );

    // Reload the popup and verify both storage and the bound UI survive.
    await evaluate(client, popupSession, `(window.__watSmokeStale = true)`);
    await client.send("Page.reload", { ignoreCache: true }, popupSession);
    await sleep(100);
    await waitFor(client, popupSession, POPUP_READY, Boolean, {
      timeout: 15000,
      label: "popup reload",
    });
    const reloadedUi = await evaluate(
      client,
      popupSession,
      `(() => ({
        version: chrome.runtime.getManifest().version,
        privacy: document.querySelector('[data-setting="ui.privacyMode"]').checked,
        autoBlur: document.querySelector('[data-setting="ui.autoBlurOnBlur"]').checked,
        compactList: document.querySelector('[data-setting="ui.compactList"]').checked,
        hideAvatars: document.querySelector('[data-setting="ui.hideAvatars"]').checked,
        spacing: document.querySelector('[data-setting="ui.messageSpacing"]').value,
        bubble: document.querySelector('[data-setting="ui.bubbleWidth"]').value,
        maxAge: document.querySelector('[data-setting="media.maxAgeDays"]').value,
        quickPressed: document.querySelector("#quick-recovery").getAttribute("aria-pressed"),
        defaultColor: document.querySelector("#bg-default-color").value,
        defaultClearDisabled: document.querySelector("#btn-default-bg-clear").disabled,
        palette: document.querySelector("#palette-select").value,
        paletteCustomHidden: document.querySelector("#palette-custom").hidden,
        customAccent: document.querySelector('[data-setting="dark.custom.accent"]').value,
        blackBubblesHidden: document.querySelector("#row-black-bubbles").hidden,
        bgRows: Array.from(document.querySelectorAll("#bg-list .bg-item")).map((row) => ({
          title: row.querySelector(".bg-item__name") ? row.querySelector(".bg-item__name").title : "",
          type: row.querySelector(".bg-item__type") ? row.querySelector(".bg-item__type").textContent : ""
        }))
      }))()`
    );
    check(
      "popup: controls restored after reload",
      {
        version: reloadedUi.version,
        privacy: reloadedUi.privacy,
        autoBlur: reloadedUi.autoBlur,
        compactList: reloadedUi.compactList,
        hideAvatars: reloadedUi.hideAvatars,
        spacing: reloadedUi.spacing,
        bubble: reloadedUi.bubble,
        maxAge: reloadedUi.maxAge,
        quickPressed: reloadedUi.quickPressed,
        defaultColor: reloadedUi.defaultColor,
        defaultClearDisabled: reloadedUi.defaultClearDisabled,
        palette: reloadedUi.palette,
        paletteCustomHidden: reloadedUi.paletteCustomHidden,
        customAccent: reloadedUi.customAccent,
        blackBubblesHidden: reloadedUi.blackBubblesHidden,
      },
      {
        version: manifest.version,
        privacy: true,
        autoBlur: true,
        compactList: true,
        hideAvatars: true,
        spacing: "8",
        bubble: "75",
        maxAge: "7",
        quickPressed: "true",
        defaultColor: "#123456",
        defaultClearDisabled: false,
        palette: "custom",
        paletteCustomHidden: false,
        customAccent: "#ff4d4d",
        blackBubblesHidden: true,
      }
    );
    check(
      "popup: default background listed after reload",
      reloadedUi.bgRows.some((row) => row.title === "__default__"),
      true
    );

    /* ---- fake WhatsApp page --------------------------------------------- */

    const wa = await openPage(client, null);
    const waSession = wa.sessionId;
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
            body: isDocument
              ? Buffer.from(FIXTURE_HTML, "utf8").toString("base64")
              : Buffer.from("", "utf8").toString("base64"),
          },
          waSession
        );
      } catch (_) {
        try {
          await client.send("Fetch.continueRequest", { requestId }, waSession);
        } catch (_) {
          /* target closed / request gone */
        }
      }
    });
    await client.send(
      "Fetch.enable",
      { patterns: [{ urlPattern: "https://web.whatsapp.com/*", requestStage: "Request" }] },
      waSession
    );
    const nav = await client.send("Page.navigate", { url: FIXTURE_URL }, waSession);
    if (nav && nav.errorText) {
      throw new Error(`fixture navigation failed: ${nav.errorText}`);
    }
    const waContext = await waitIsolatedContext(waSession, extensionId);

    await waitFor(
      client,
      waSession,
      `(() => {
        const root = document.documentElement;
        if (!root || !window.WAT || !window.WAT.features) return false;
        if (!root.getAttribute("data-wat-build")) return false;
        return !!window.WAT.features.getSettings();
      })()`,
      Boolean,
      { timeout: 15000, label: "content script boot", contextId: waContext }
    );
    await waitFor(
      client,
      waSession,
      `window.WAT.deleted.cachedCount()`,
      (n) => Number(n) >= 3,
      { timeout: 5000, label: "initial message cache", contextId: waContext }
    );
    offFetch();
    await client.send("Fetch.disable", {}, waSession).catch(() => {});

    const boot = await evaluate(
      client,
      waSession,
      `(() => ({
        version: window.WAT.VERSION,
        build: document.documentElement.getAttribute("data-wat-build"),
        observer: window.WAT.watcher.isRunning(),
        chat: window.WAT.chat.identify(),
        classes: Array.from(document.documentElement.classList),
        spacingVar: document.documentElement.style.getPropertyValue("--wat-message-spacing").trim(),
        bubbleVar: document.documentElement.style.getPropertyValue("--wat-bubble-width").trim()
      }))()`,
      { contextId: waContext }
    );
    check("content: injected and stamped", Boolean(boot.build), true);
    check("content: version matches manifest", boot.version, manifest.version);
    check("content: watcher running", boot.observer, true);
    check(
      "content: JID chat identity from message data-id",
      {
        key: boot.chat && boot.chat.key,
        jid: boot.chat && boot.chat.jid,
        label: boot.chat && boot.chat.label,
        source: boot.chat && boot.chat.source,
      },
      { key: CHAT_JID, jid: CHAT_JID, label: "Alice", source: "message-data-id" }
    );
    check(
      "layout: privacy and density classes/vars applied",
      {
        privacy: boot.classes.includes("wat-privacy-mode"),
        spacingClass: boot.classes.includes("wat-message-spacing"),
        bubbleClass: boot.classes.includes("wat-bubble-width"),
        spacingVar: boot.spacingVar,
        bubbleVar: boot.bubbleVar,
      },
      {
        privacy: true,
        spacingClass: true,
        bubbleClass: true,
        spacingVar: "8px",
        bubbleVar: "75%",
      }
    );

    // Layout on the 2026 chat list DOM (#pane-side + virtualized rows):
    // compact list scales rows via zoom (inline transform offsets scale with
    // it, so rows stay aligned), and hide-avatars hides chat-list + header
    // profile photos.
    const layoutFixInfo = await evaluate(
      client,
      waSession,
      `(() => {
        const row1 = document.querySelector('#pane-side [data-testid="list-item-0"]');
        const row2 = document.querySelector('#pane-side [data-testid="list-item-1"]');
        const r1 = row1.getBoundingClientRect();
        const r2 = row2.getBoundingClientRect();
        const av = document.getElementById("chat-avatar").getBoundingClientRect();
        return {
          compactClass: document.documentElement.classList.contains("wat-compact-list"),
          hideAvatarsClass: document.documentElement.classList.contains("wat-hide-avatars"),
          rowScale: getComputedStyle(row1).scale,
          rowShrunk: r1.height > 50 && r1.height < 64,
          gapTracksHeight: Math.abs(r2.top - r1.top - r1.height) < 1.5,
          avatarPreserved: Math.abs(av.width - 49) < 1 && Math.abs(av.height - 49) < 1,
          wideClass: document.documentElement.classList.contains("wat-wide-panel"),
          sidebarNarrowed: (() => {
            const w = document.getElementById("chatlist-pane").getBoundingClientRect().width;
            return w > 170 && w < 230;
          })(),
          avatarSquare: Math.abs(av.width - av.height) < 0.5,
          chatAvatarHidden:
            getComputedStyle(document.getElementById("chat-avatar")).visibility === "hidden",
          headerAvatarHidden:
            getComputedStyle(document.getElementById("header-avatar")).visibility === "hidden"
        };
      })()`,
      { contextId: waContext }
    );
    check(
      "layout: compact chat list + hide avatars work on #pane-side DOM",
      layoutFixInfo,
      {
        compactClass: true,
        hideAvatarsClass: true,
        rowScale: "0.82",
        rowShrunk: true,
        gapTracksHeight: true,
        avatarPreserved: true,
        avatarSquare: true,
        wideClass: true,
        sidebarNarrowed: true,
        chatAvatarHidden: true,
        headerAvatarHidden: true,
      }
    );

    // Custom palette from the popup (Red preset) reaches the WhatsApp page via
    // storage: class, inline --wat-p-* vars and the WDS/legacy tokens derived
    // from them; black-bubbles is suppressed so custom bubbles win.
    const paletteVars = await evaluate(
      client,
      waSession,
      `(() => {
        const html = document.documentElement;
        const cs = getComputedStyle(html);
        const prop = (name) => cs.getPropertyValue(name).trim();
        return {
          customClass: html.classList.contains("wat-custom-palette"),
          blackBubblesClass: html.classList.contains("wat-black-bubbles"),
          inlineAccent: html.style.getPropertyValue("--wat-p-accent").trim(),
          accent: prop("--WDS-accent"),
          accentRgb: prop("--WDS-accent-RGB"),
          bubbleOut: prop("--WDS-systems-bubble-surface-outgoing"),
          bubbleOutRgb: prop("--WDS-systems-bubble-surface-outgoing-RGB"),
          bubbleIn: prop("--WDS-systems-bubble-surface-incoming"),
          background: prop("--background-default"),
          text: prop("--WDS-content-default"),
          onAccent: prop("--WDS-content-on-accent"),
        };
      })()`,
      { contextId: waContext }
    );
    check(
      "layout: custom red palette applied via classes and token overrides",
      paletteVars,
      {
        customClass: true,
        blackBubblesClass: false,
        inlineAccent: "#ff4d4d",
        accent: "#ff4d4d",
        accentRgb: "255, 77, 77",
        bubbleOut: "#7a1f1f",
        bubbleOutRgb: "122, 31, 31",
        bubbleIn: "#1a1111",
        background: "#120606",
        text: "#f5e8e8",
        onAccent: "#ffffff",
      }
    );

    const css = await evaluate(
      client,
      waSession,
      `(() => {
        const row = document.querySelector("#main [data-id]");
        const bubble = document.querySelector("#main [data-id] .message-in");
        const host = document.getElementById("main");
        return {
          rowMarginTop: getComputedStyle(row).marginTop,
          bubbleMaxWidth: getComputedStyle(bubble).maxWidth,
          bgColor: host.style.getPropertyValue("--wat-bg-color").trim(),
          bgApplied: host.getAttribute("data-wat-chat-bg")
        };
      })()`,
      { contextId: waContext }
    );
    // The blur fades in over 160ms; wait out the transition before asserting.
    const blurFilter = await waitFor(
      client,
      waSession,
      `getComputedStyle(document.getElementById("app")).filter`,
      (value) => /blur\(14px\)/.test(String(value)),
      { timeout: 3000, label: "privacy blur transition", contextId: waContext }
    );
    check("css: privacy blur computed on #app", /blur\(14px\)/.test(blurFilter), true);
    check("css: conversation density margin computed", css.rowMarginTop, "8px");
    check("css: bubble width rule active", css.bubbleMaxWidth !== "none" && Boolean(css.bubbleMaxWidth), true);

    // Auto blur responds to real window focus/blur events.
    const autoBlur = await evaluate(
      client,
      waSession,
      `(() => {
        const root = document.documentElement;
        window.dispatchEvent(new Event("blur"));
        const afterBlur = root.classList.contains("wat-auto-blur");
        window.dispatchEvent(new Event("focus"));
        const afterFocus = root.classList.contains("wat-auto-blur");
        return { afterBlur, afterFocus };
      })()`,
      { contextId: waContext }
    );
    check("layout: auto-blur toggles on blur/focus", autoBlur, {
      afterBlur: true,
      afterFocus: false,
    });

    // Global default background applied to a chat without its own entry.
    const probe = await evaluate(client, waSession, `window.WAT.backgrounds.probe()`, {
      contextId: waContext,
    });
    check(
      "background: default fallback probe",
      {
        chatKey: probe.chatKey,
        chatLabel: probe.chatLabel,
        entryFound: probe.entryFound,
        entrySource: probe.entrySource,
        defaultUsed: probe.defaultUsed,
        entryType: probe.entryType,
        entryId: probe.entryId,
        applied: probe.applied,
        problems: probe.problems,
      },
      {
        chatKey: CHAT_JID,
        chatLabel: "Alice",
        entryFound: true,
        entrySource: "default",
        defaultUsed: true,
        entryType: "color",
        entryId: "default",
        applied: true,
        problems: [],
      }
    );
    check(
      "background: default color painted on wallpaper layer",
      { color: css.bgColor, attr: css.bgApplied },
      { color: "#123456", attr: "1" }
    );

    /* ---- persistent picker window for file inputs ---------------------- */

    const picker = await openPage(
      client,
      `chrome-extension://${extensionId}/src/popup/popup.html?standalone=1&focus=chat-image`
    );
    const pickerSession = picker.sessionId;
    await waitFor(client, pickerSession, POPUP_READY, Boolean, {
      timeout: 15000,
      label: "picker window init",
    });
    const pickerInfo = await evaluate(
      client,
      pickerSession,
      `(() => ({
        standalone: document.documentElement.classList.contains("standalone"),
        type: document.querySelector("#bg-type").value,
        note: document.querySelector("#bg-note").textContent,
        chat: document.querySelector("#bg-chat-name").textContent,
        focused: document.activeElement ? document.activeElement.id : "",
        saveDisabled: document.querySelector("#btn-bg-save").disabled
      }))()`
    );
    check(
      "picker: standalone window focuses chat background editor",
      pickerInfo,
      {
        standalone: true,
        type: "image",
        note: "This window stays open while you choose an image. Pick one, then press Apply.",
        chat: "Alice",
        focused: "btn-bg-image",
        saveDisabled: false,
      }
    );

    // Simulate choosing a real image file in the standalone window.
    await client.send("DOM.enable", {}, pickerSession);
    const pickerDoc = await client.send("DOM.getDocument", { depth: 0 }, pickerSession);
    const fileInput = await client.send(
      "DOM.querySelector",
      { nodeId: pickerDoc.root.nodeId, selector: "#bg-image" },
      pickerSession
    );
    await client.send(
      "DOM.setFileInputFiles",
      {
        nodeId: fileInput.nodeId,
        files: [join(ROOT, "src/assets/icons/icon-16.png")],
      },
      pickerSession
    );
    await evaluate(
      client,
      pickerSession,
      `(() => {
        const input = document.querySelector("#bg-image");
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`
    );
    const imageReady = await waitFor(
      client,
      pickerSession,
      `({
        name: document.querySelector("#bg-image-name").textContent,
        note: document.querySelector("#bg-note").textContent
      })`,
      (v) => v && /icon-16\.png/.test(v.name) && /Image ready/.test(v.note),
      { timeout: 5000, label: "chosen image downscaled" }
    );
    check(
      "picker: chosen image processed in persistent window",
      {
        name: /icon-16\.png/.test(imageReady.name),
        note: /Image ready/.test(imageReady.note),
      },
      { name: true, note: true }
    );

    // Choose a non-default adaptation: contain + bottom-right anchor, plus
    // blur/brightness/sharpness effects, before applying.
    await evaluate(
      client,
      pickerSession,
      `(() => {
        document.querySelector("#bg-fit").value = "contain";
        document.querySelector("#bg-position").value = "bottom right";
        document.querySelector("#bg-blur").value = "4";
        document.querySelector("#bg-brightness").value = "120";
        document.querySelector("#bg-sharpen").value = "60";
        for (const el of document.querySelectorAll("input[data-unit]")) {
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
        return {
          sharpenLabel: document.querySelector("#bg-sharpen-out").textContent,
          blurLabel: document.querySelector("#bg-blur-out").textContent
        };
      })()`
    ).then((labels) =>
      check("picker: effect value labels update live", labels, {
        sharpenLabel: "60%",
        blurLabel: "4 px",
      })
    );
    await evaluate(
      client,
      pickerSession,
      `(() => { document.querySelector("#btn-bg-save").click(); return true; })()`
    );
    const chatBgStored = await waitStorage(
      client,
      pickerSession,
      (s) =>
        s.backgrounds &&
        Array.isArray(s.backgrounds.items) &&
        s.backgrounds.items.some((item) => item.key === CHAT_JID && item.type === "image"),
      "chat background image"
    );
    const storedChatItem = chatBgStored.backgrounds.items.find((item) => item.key === CHAT_JID);
    const chatBgId = storedChatItem.id;
    check(
      "picker: fit, position and effects persisted on the entry",
      {
        fit: storedChatItem.fit,
        position: storedChatItem.position,
        blur: storedChatItem.blur,
        brightness: storedChatItem.brightness,
        sharpen: storedChatItem.sharpen,
      },
      { fit: "contain", position: "bottom right", blur: 4, brightness: 1.2, sharpen: 0.6 }
    );
    const storedImage = await evaluate(
      client,
      pickerSession,
      `(async () => {
        const got = await chrome.storage.local.get(${JSON.stringify("watBg:")} + ${JSON.stringify(chatBgId)});
        const value = got[${JSON.stringify("watBg:")} + ${JSON.stringify(chatBgId)}] || "";
        return { kind: String(value).slice(0, 23), length: value.length };
      })()`
    );
    check(
      "picker: chat image stored and painted on fixture chat",
      {
        localImage: storedImage.kind === "data:image/jpeg;base64," && storedImage.length > 100,
      },
      { localImage: true }
    );
    const pickerProbe = await waitFor(
      client,
      waSession,
      `window.WAT.backgrounds.probe()`,
      (v) =>
        v &&
        v.entrySource === "chat" &&
        v.entryType === "image" &&
        v.applied === true &&
        v.imageInStorage === true,
      { timeout: 5000, label: "picked image painted", contextId: waContext }
    );
    check(
      "picker: chat image applied live to WhatsApp page",
      {
        source: pickerProbe.entrySource,
        type: pickerProbe.entryType,
        applied: pickerProbe.applied,
        imageInStorage: pickerProbe.imageInStorage,
      },
      { source: "chat", type: "image", applied: true, imageInStorage: true }
    );

    // WhatsApp stacks its own wallpaper layers inside #main (masked doodle
    // overlay + stock wallpaper image + dim layer). The custom image paints on
    // #main itself (via a filtered ::before layer because effects are active),
    // and every one of those extra layers must be hidden, or it masks/covers
    // the image (the "image doesn't show" / "two wallpapers" bug).
    const layerInfo = await evaluate(
      client,
      waSession,
      `(() => {
        const main = document.getElementById("main");
        const extra = document.getElementById("chat-wallpaper-2");
        const layerOpacities = [
          "chat-wallpaper",
          "stock-wallpaper"
        ].map((id) => getComputedStyle(document.getElementById(id)).opacity);
        const mainStyle = getComputedStyle(main);
        const before = getComputedStyle(main, "::before");
        return {
          hostPainted: main.getAttribute("data-wat-chat-bg"),
          paneMarked: main.getAttribute("data-wat-bg-pane"),
          layerOnlyMarker: main.hasAttribute("data-wat-bg-wallpaper-off"),
          extraOpacity: getComputedStyle(extra).opacity,
          layerOpacities,
          fxMarker: main.getAttribute("data-wat-bg-fx"),
          hostHasImage: /data:image\\/jpeg;base64/.test(
            main.style.getPropertyValue("--wat-bg-image")
          ),
          mainBgImage: mainStyle.backgroundImage,
          beforeHasImage: /url\\("data:image\\/jpeg;base64,/.test(before.backgroundImage),
          // With two layers (veil + image) some Chromium versions repeat the
          // value per layer ("contain, contain") and others collapse equal
          // values ("contain"), so assert on every comma-separated entry.
          beforeBgSize:
            before.backgroundSize.split(",").length > 0 &&
            before.backgroundSize
              .split(",")
              .every((part) => part.trim() === "contain"),
          beforeBgPosition:
            before.backgroundPosition.split(",").length > 0 &&
            before.backgroundPosition
              .split(",")
              .every((part) => part.trim() === "100% 100%"),
          beforeBlur: /blur\\(4px\\)/.test(before.filter),
          beforeBrightness: /brightness\\(1\\.2\\)/.test(before.filter),
          beforeSharpen: /url\\("#wat-bg-sharpen"\\)/.test(before.filter),
          sharpenFilterNode: !!document.querySelector("#wat-bg-fx-svg feComposite"),
          sharpenK2: (
            document.querySelector("#wat-bg-fx-svg feComposite") || { getAttribute: () => "" }
          ).getAttribute("k2"),
          paintedSelectorMatchesMain:
            main.matches("[data-testid=\\"conversation-panel-wrapper\\"], #main")
        };
      })()`,
      { contextId: waContext }
    );
    check(
      "background: custom image paints on #main and hides WhatsApp's own layers",
      {
        hostPainted: layerInfo.hostPainted,
        paneMarked: layerInfo.paneMarked,
        layerOnlyMarker: layerInfo.layerOnlyMarker,
        extraOpacity: layerInfo.extraOpacity,
        layerOpacities: layerInfo.layerOpacities,
        hostHasImage: layerInfo.hostHasImage,
        paintedSelectorMatchesMain: layerInfo.paintedSelectorMatchesMain,
      },
      {
        hostPainted: "1",
        paneMarked: "1",
        layerOnlyMarker: false,
        extraOpacity: "0",
        layerOpacities: ["0", "0"],
        hostHasImage: true,
        paintedSelectorMatchesMain: true,
      }
    );
    check(
      "background: contain fit, anchor and blur/brightness/sharpen filters render",
      {
        fxMarker: layerInfo.fxMarker,
        mainBgImage: layerInfo.mainBgImage,
        beforeHasImage: layerInfo.beforeHasImage,
        beforeBgSize: layerInfo.beforeBgSize,
        beforeBgPosition: layerInfo.beforeBgPosition,
        beforeBlur: layerInfo.beforeBlur,
        beforeBrightness: layerInfo.beforeBrightness,
        beforeSharpen: layerInfo.beforeSharpen,
        sharpenFilterNode: layerInfo.sharpenFilterNode,
        sharpenK2: layerInfo.sharpenK2,
      },
      {
        fxMarker: "1",
        mainBgImage: "none",
        beforeHasImage: true,
        beforeBgSize: true,
        beforeBgPosition: true,
        beforeBlur: true,
        beforeBrightness: true,
        beforeSharpen: true,
        sharpenFilterNode: true,
        sharpenK2: "1.84",
      }
    );
    await closeTargetQuietly(client, picker.targetId);

    const defaultPicker = await openPage(
      client,
      `chrome-extension://${extensionId}/src/popup/popup.html?standalone=1&focus=default-image`
    );
    const defaultPickerSession = defaultPicker.sessionId;
    await waitFor(client, defaultPickerSession, POPUP_READY, Boolean, {
      timeout: 15000,
      label: "default picker window init",
    });
    const defaultPickerInfo = await evaluate(
      client,
      defaultPickerSession,
      `(() => ({
        type: document.querySelector("#bg-default-type").value,
        note: document.querySelector("#bg-default-note").textContent,
        focused: document.activeElement ? document.activeElement.id : ""
      }))()`
    );
    check(
      "picker: default wallpaper editor opens image chooser window",
      defaultPickerInfo,
      {
        type: "image",
        note: "This window stays open while you choose an image. Pick one, then press Apply.",
        focused: "btn-default-bg-image",
      }
    );
    await closeTargetQuietly(client, defaultPicker.targetId);

    /* ---- deleted-message recovery -------------------------------------- */

    const mutated = await evaluate(
      client,
      waSession,
      `(() => {
        const row = document.querySelector('[data-id="${MSG_B}"]');
        const text = row && row.querySelector(".text");
        if (!row || !text) return false;
        text.textContent = "This message was deleted";
        return true;
      })()`,
      { contextId: waContext }
    );
    check("deleted: simulated notice mutation", mutated, true);
    const recovered = await waitFor(
      client,
      waSession,
      `(() => {
        const row = document.querySelector('[data-id="${MSG_B}"]');
        const block = row && row.querySelector("[data-wat-recovered]");
        const textEl = block && block.querySelector(".wat-recovered__text");
        const badge = document.querySelector("[data-wat-indicator] .wat-indicator__badge");
        return {
          text: textEl ? textEl.textContent : null,
          from: row ? row.getAttribute("data-wat-recovered-from") : null,
          noticeHidden: !!(row && row.querySelector(".wat-deleted-original")),
          list: window.WAT.deleted.list().map((item) => item.text),
          recoveredCount: window.WAT.deleted.recoveredCount(),
          keyHits: window.WAT.deleted.stats().key,
          indicator: !!document.querySelector("[data-wat-indicator]"),
          badge: badge ? badge.textContent : null
        };
      })()`,
      (value) => value && value.text === DELETED_TEXT,
      { timeout: 6000, label: "deleted-message recovery", contextId: waContext }
    );
    check(
      "deleted: message recovered in place from cache",
      {
        text: recovered.text,
        from: recovered.from,
        noticeHidden: recovered.noticeHidden,
        list: recovered.list,
        recoveredCount: recovered.recoveredCount,
        keyHit: recovered.keyHits >= 1,
        badge: recovered.badge,
      },
      {
        text: DELETED_TEXT,
        from: MSG_B,
        noticeHidden: true,
        list: [DELETED_TEXT],
        recoveredCount: 1,
        keyHit: true,
        badge: "1",
      }
    );
    check("deleted: header indicator rendered", recovered.indicator, true);

    // Live settings propagation popup -> content script, no page reload.
    await evaluate(
      client,
      popupSession,
      `(() => { document.querySelector('[data-setting="ui.privacyMode"]').click(); return true; })()`
    );
    await waitStorage(client, popupSession, (s) => s.ui && s.ui.privacyMode === false, "privacy off");
    await waitFor(
      client,
      waSession,
      `document.documentElement.classList.contains("wat-privacy-mode")`,
      (v) => v === false,
      { timeout: 5000, label: "privacy class removed live", contextId: waContext }
    );
    await evaluate(
      client,
      popupSession,
      `(() => { document.querySelector('[data-setting="ui.privacyMode"]').click(); return true; })()`
    );
    await waitStorage(client, popupSession, (s) => s.ui && s.ui.privacyMode === true, "privacy on");
    await waitFor(
      client,
      waSession,
      `document.documentElement.classList.contains("wat-privacy-mode")`,
      (v) => v === true,
      { timeout: 5000, label: "privacy class restored live", contextId: waContext }
    );
    check("content: live settings change applied", true, true);

    /* ---- service-worker chunked media store ---------------------------- */

    const mediaExpression = `(async () => {
      const S = window.WAT_SHARED;
      const send = (m) => chrome.runtime.sendMessage(m);
      const CHUNK = S.MEDIA_CHUNK_CHARS;
      const limits = {
        maxFiles: 100,
        maxBytes: 100 * 1024 * 1024,
        maxAgeDays: 30,
        clearOnStartup: false
      };
      const nonce = Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      const makeData = (a, b, tag) => {
        const c0 = a.repeat(CHUNK - 8) + ("T" + tag + "00000000").slice(0, 8);
        const c1 = b.repeat(37) + ("E" + tag + "000000").slice(0, 6);
        return { data: c0 + c1, chunks: [c0, c1] };
      };
      const upload = async (key, suffix, a, b, tag, at) => {
        const made = makeData(a, b, tag);
        const uploadId =
          "smoke-" + nonce + "-" + suffix + "-" + Math.random().toString(36).slice(2, 6);
        const rec = {
          key,
          mime: "image/png",
          kind: "image",
          ext: "png",
          size: made.data.length,
          at
        };
        const begin = await send({
          type: "wat-media-put-begin",
          uploadId,
          rec,
          totalChars: made.data.length,
          totalChunks: 2,
          limits
        });
        const p0 = await send({
          type: "wat-media-put-chunk",
          uploadId,
          index: 0,
          last: false,
          data: made.chunks[0],
          limits
        });
        const p1 = await send({
          type: "wat-media-put-chunk",
          uploadId,
          index: 1,
          last: true,
          data: made.chunks[1],
          limits
        });
        return { begin, p0, p1, chunks: made.chunks, ok: !!(begin.ok && p0.ok && p0.done === false && p1.ok && p1.done === true) };
      };
      const now = Date.now();
      const oldKey = "smoke/" + nonce + "/old";
      const keepKey = "smoke/" + nonce + "/keep";
      const freshKey = "smoke/" + nonce + "/fresh";
      const oldUp = await upload(oldKey, "old", "O", "o", "OLD", now - 10 * 24 * 60 * 60 * 1000);
      const keepUp = await upload(keepKey, "keep", "K", "k", "KEP", now - 1000);
      const freshUp = await upload(freshKey, "fresh", "F", "f", "FRS", now);

      const hasOld = await send({ type: "wat-media-has", key: oldKey });
      const metaOld = await send({ type: "wat-media-get", key: oldKey });
      const c0Old = await send({ type: "wat-media-get-chunk", key: oldKey, index: 0 });
      const c1Old = await send({ type: "wat-media-get-chunk", key: oldKey, index: 1 });
      const badIdx = await send({ type: "wat-media-get-chunk", key: oldKey, index: 2 });
      const stats1 = await send({ type: "wat-media-stats" });

      const pruneAge = await send({
        type: "wat-media-prune",
        limits: Object.assign({}, limits, { maxAgeDays: 5 })
      });
      const oldAfterAge = await send({ type: "wat-media-has", key: oldKey });
      const oldChunkAfterAge = await send({ type: "wat-media-get-chunk", key: oldKey, index: 0 });
      const keepAfterAge = await send({ type: "wat-media-has", key: keepKey });
      const freshAfterAge = await send({ type: "wat-media-has", key: freshKey });

      const pruneCount = await send({
        type: "wat-media-prune",
        limits: Object.assign({}, limits, { maxAgeDays: 0, maxFiles: 1 })
      });
      const keepAfterCount = await send({ type: "wat-media-has", key: keepKey });
      const freshAfterCount = await send({ type: "wat-media-has", key: freshKey });
      const freshChunk = await send({ type: "wat-media-get-chunk", key: freshKey, index: 1 });
      const stats2 = await send({ type: "wat-media-stats" });

      const clear = await send({ type: "wat-media-clear" });
      const stats3 = await send({ type: "wat-media-stats" });

      return {
        uploadsOk: oldUp.ok && keepUp.ok && freshUp.ok,
        hasOld: !!(hasOld.ok && hasOld.found),
        metaChunked: !!(
          metaOld.ok &&
          metaOld.chunked === true &&
          metaOld.chunkCount === 2 &&
          metaOld.rec &&
          metaOld.rec.chunked === true &&
          metaOld.rec.data === undefined
        ),
        chunksMatch: !!(
          c0Old.ok &&
          c0Old.last === false &&
          c0Old.data === oldUp.chunks[0] &&
          c1Old.ok &&
          c1Old.last === true &&
          c1Old.data === oldUp.chunks[1]
        ),
        badIndexRejected: !!(badIdx && badIdx.ok === false && badIdx.error === "bad-index"),
        stats1Ok: !!(
          stats1.ok &&
          stats1.count >= 3 &&
          stats1.bytes >= (CHUNK + 43) * 3
        ),
        pruneAgeOk: !!pruneAge.ok,
        oldRemovedAfterAge: !!(
          oldAfterAge.ok &&
          oldAfterAge.found === false &&
          oldChunkAfterAge.ok === false &&
          oldChunkAfterAge.error === "missing"
        ),
        keptAfterAge: !!(
          keepAfterAge.ok &&
          keepAfterAge.found === true &&
          freshAfterAge.ok &&
          freshAfterAge.found === true
        ),
        pruneCountOk: !!pruneCount.ok,
        countPruned: !!(
          keepAfterCount.ok &&
          keepAfterCount.found === false &&
          freshAfterCount.ok &&
          freshAfterCount.found === true
        ),
        freshReads: !!(freshChunk.ok && freshChunk.data === freshUp.chunks[1]),
        stats2Ok: !!(stats2.ok && stats2.count === 1),
        clearOk: !!(clear.ok && stats3.ok && stats3.count === 0 && stats3.bytes === 0)
      };
    })()`;
    const media = await evaluate(client, popupSession, mediaExpression);
    check(
      "worker media: chunked round-trip, age/count prune, clear",
      media,
      {
        uploadsOk: true,
        hasOld: true,
        metaChunked: true,
        chunksMatch: true,
        badIndexRejected: true,
        stats1Ok: true,
        pruneAgeOk: true,
        oldRemovedAfterAge: true,
        keptAfterAge: true,
        pruneCountOk: true,
        countPruned: true,
        freshReads: true,
        stats2Ok: true,
        clearOk: true,
      }
    );

    /* ---- button opens the persistent picker window through chrome.windows ---- */

    await evaluate(
      client,
      popupSession,
      `(() => { document.querySelector("#btn-bg-image").click(); return true; })()`
    );
    let pickerTarget = null;
    const pickerDeadline = Date.now() + 5000;
    while (Date.now() < pickerDeadline) {
      const { targetInfos } = await client.send("Target.getTargets");
      pickerTarget = targetInfos.find((t) =>
        String(t.url || "").includes(
          "/src/popup/popup.html?standalone=1&focus=chat-image"
        )
      );
      if (pickerTarget) break;
      await sleep(100);
    }
    check(
      "popup picker: choose button opens persistent extension window",
      Boolean(pickerTarget),
      true
    );
    if (pickerTarget) await closeTargetQuietly(client, pickerTarget.targetId);
  } catch (err) {
    failed++;
    console.error(`FAIL  browser smoke aborted: ${err && err.message ? err.message : err}`);
    if (stderrTail.trim()) {
      const tail = stderrTail.trim().split("\n").slice(-8).join("\n");
      console.error("browser stderr (tail):\n" + tail);
    }
  } finally {
    /* Ask the browser to shut down cleanly first so its helper processes close
       the profile files; fall back to signalling the process group. */
    if (client && !client.closed) {
      await Promise.race([
        client.send("Browser.close", {}, undefined, 1500).catch(() => {}),
        sleep(1500),
      ]);
      client.close();
    }
    await stopBrowser(child);
    for (let attempt = 0; attempt < 15; attempt++) {
      try {
        rmSync(profileDir, { recursive: true, force: true });
        break;
      } catch (_) {
        /* Chromium children can still be releasing files just after exit. */
        await sleep(150);
      }
    }
  }

  if (failed) {
    console.log(`\n${failed} smoke check(s) failed`);
    process.exitCode = 1;
  } else {
    console.log("\nall good");
  }
}

await main();
