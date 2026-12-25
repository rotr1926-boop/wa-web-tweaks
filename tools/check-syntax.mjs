/**
 * Dependency-free syntax, manifest, asset and localisation sanity check.
 *
 *   node tools/check-syntax.mjs
 *
 * Runs `node --check` on every JavaScript file in src/ and tools/, parses every
 * JSON file (including `_locales` messages), verifies that script/style
 * references in the popup, welcome page and manifest point at real files, and
 * checks that every localisation key is present and well-formed in every locale.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");

let failures = 0;
const fail = (msg) => {
  failures++;
  console.error("✗ " + msg);
};

function walk(dir, acc = []) {
  for (const entry of readdirSync(dir).sort()) {
    if (entry === "node_modules" || entry === ".git") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, acc);
    else acc.push(full);
  }
  return acc;
}

const allFiles = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "tools"))];
let jsCount = 0;
let jsonCount = 0;

for (const full of allFiles) {
  const rel = relative(ROOT, full);
  if (full.endsWith(".js") || full.endsWith(".mjs")) {
    jsCount++;
    try {
      execFileSync(process.execPath, ["--check", full], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      fail(`${rel}: ${String(err.stderr || err.message).trim()}`);
    }
  } else if (full.endsWith(".json")) {
    jsonCount++;
    try {
      JSON.parse(readFileSync(full, "utf8"));
    } catch (err) {
      fail(`${rel}: invalid JSON (${err.message})`);
    }
  }
}

/* Manifest references and page assets. */
let manifest = null;
try {
  manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
  const refs = [
    ...Object.values(manifest.icons || {}),
    ...Object.values(manifest.action?.default_icon || {}),
    ...(manifest.action?.default_popup ? [manifest.action.default_popup] : []),
    ...(manifest.background?.service_worker ? [manifest.background.service_worker] : []),
    ...(manifest.content_scripts || []).flatMap((cs) => [...(cs.js || []), ...(cs.css || [])]),
  ];
  for (const ref of refs) {
    if (!existsSync(join(ROOT, ref))) fail(`manifest.json references missing file: ${ref}`);
  }
  if (manifest.browser_specific_settings) {
    fail("manifest.json must stay Chrome-clean (put gecko keys in the Firefox build step)");
  }
} catch (err) {
  fail("manifest.json: " + err.message);
}

/* Keep release versions in sync: manifest.json drives the packages and the
   release tag check, while package.json and the content-script fallback should
   never drift from it. */
if (manifest) {
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    if (pkg.version !== manifest.version) {
      fail(`package.json version ${pkg.version} differs from manifest.json ${manifest.version}`);
    }
  } catch (err) {
    fail("package.json: " + err.message);
  }
  try {
    const nsSource = readFileSync(join(ROOT, "src/content/namespace.js"), "utf8");
    const nsVersion = /let\s+version\s*=\s*"([^"]+)"/.exec(nsSource);
    if (!nsVersion || nsVersion[1] !== manifest.version) {
      fail(
        `src/content/namespace.js fallback version ${
          nsVersion ? nsVersion[1] : "(missing)"
        } differs from manifest.json ${manifest.version}`
      );
    }
  } catch (err) {
    fail("src/content/namespace.js: " + err.message);
  }
}

const htmlFiles = allFiles.filter((f) => f.endsWith(".html"));
for (const full of htmlFiles) {
  const page = relative(ROOT, full);
  const html = readFileSync(full, "utf8");
  // Tool-only HTML templates (e.g. tools/screenshot-fixture.html) contain
  // build-time placeholders such as {{AVATAR_MC}} instead of final assets.
  if (/\{\{[A-Z_]+\}\}/.test(html)) continue;
  const dir = dirname(full);
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const ref = m[1];
    if (/^(https?:|data:|#)/.test(ref)) continue;
    if (!existsSync(resolve(dir, ref))) fail(`${page} references missing asset: ${ref}`);
  }
}

/* Localisation ------------------------------------------------------------ */

const localesDir = join(ROOT, "_locales");
const localeData = new Map();
let defaultLocale = manifest?.default_locale || null;

if (existsSync(localesDir)) {
  if (!defaultLocale) fail("_locales/ exists but manifest.json has no default_locale");
  const localeNames = readdirSync(localesDir)
    .filter((name) => statSync(join(localesDir, name)).isDirectory())
    .sort();
  if (!localeNames.length) fail("_locales/ contains no locale directories");
  if (defaultLocale && !localeNames.includes(defaultLocale)) {
    fail(`default_locale "${defaultLocale}" has no _locales/${defaultLocale}/messages.json`);
  }
  for (const locale of localeNames) {
    const file = join(localesDir, locale, "messages.json");
    if (!existsSync(file)) {
      fail(`_locales/${locale}/messages.json is missing`);
      continue;
    }
    jsonCount++;
    let data;
    try {
      data = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      fail(`_locales/${locale}/messages.json: invalid JSON (${err.message})`);
      continue;
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      fail(`_locales/${locale}/messages.json must be an object`);
      continue;
    }
    localeData.set(locale, data);
    for (const [key, entry] of Object.entries(data)) {
      if (!/^[A-Za-z0-9_]+$/.test(key) || key.startsWith("@@")) {
        fail(`_locales/${locale}/messages.json: invalid message name "${key}"`);
        continue;
      }
      if (!entry || typeof entry !== "object" || typeof entry.message !== "string" || !entry.message.trim()) {
        fail(`_locales/${locale}/messages.json: "${key}" has no non-empty message`);
        continue;
      }
      /* Chrome rejects malformed dollar sequences; only $1..$9 and $$ are valid. */
      const msg = entry.message;
      for (let i = 0; i < msg.length; i++) {
        if (msg[i] !== "$") continue;
        const next = msg[i + 1];
        if (next === "$") {
          i++;
        } else if (next >= "1" && next <= "9") {
          i++;
        } else {
          fail(`_locales/${locale}/messages.json: "${key}" has an invalid "$" sequence`);
          break;
        }
      }
      const numbers = new Set(Array.from(msg.matchAll(/\$([1-9])/g), (m) => m[1]));
      entry.__numbers = numbers;
    }
  }
} else if (defaultLocale) {
  fail(`manifest.json declares default_locale "${defaultLocale}" but _locales/ does not exist`);
}

if (localeData.size) {
  const referenceLocale = defaultLocale && localeData.has(defaultLocale)
    ? defaultLocale
    : localeData.keys().next().value;
  const reference = localeData.get(referenceLocale);
  const referenceKeys = new Set(Object.keys(reference));
  for (const [locale, data] of localeData) {
    const keys = new Set(Object.keys(data));
    for (const key of referenceKeys) {
      if (!keys.has(key)) fail(`_locales/${locale}/messages.json is missing key "${key}"`);
    }
    for (const key of keys) {
      if (!referenceKeys.has(key)) fail(`_locales/${locale}/messages.json has extra key "${key}"`);
    }
    for (const key of keys) {
      if (!referenceKeys.has(key) || !data[key].__numbers) continue;
      const want = [...reference[key].__numbers].sort().join(",");
      const got = [...data[key].__numbers].sort().join(",");
      if (want !== got) {
        fail(`_locales/${locale}/messages.json: "${key}" placeholders (${got || "none"}) differ from ${referenceLocale} (${want || "none"})`);
      }
    }
  }
  for (const entry of Object.values(reference)) delete entry.__numbers;
  for (const data of localeData.values()) {
    for (const entry of Object.values(data)) delete entry.__numbers;
  }

  /* Every localisation key referenced by the manifest, pages or scripts must
     exist in every locale. Keys ending in "_" are dynamic prefixes (for
     example "popup_bg_type_" + item.type) and are expanded against the locale. */
  const referenced = new Map();
  const addRef = (key, source) => {
    if (!referenced.has(key)) referenced.set(key, new Set());
    referenced.get(key).add(source);
  };

  if (manifest) {
    const rawManifest = readFileSync(join(ROOT, "manifest.json"), "utf8");
    for (const m of rawManifest.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) {
      addRef(m[1], "manifest.json");
    }
  }
  for (const full of allFiles) {
    const rel = relative(ROOT, full);
    if (full.endsWith(".html")) {
      const html = readFileSync(full, "utf8");
      for (const m of html.matchAll(
        /data-i18n(?:-html|-title|-placeholder|-aria-label)?="([A-Za-z0-9_]+)"/g
      )) {
        addRef(m[1], rel);
      }
    } else if (full.endsWith(".js") || full.endsWith(".mjs")) {
      const src = readFileSync(full, "utf8");
      const patterns = [
        /\b(?:t|tr)\(\s*["']([A-Za-z0-9_]+)["']/g,
        /NS\.i18n\.t\(\s*["']([A-Za-z0-9_]+)["']/g,
        /WAT_I18N\.t\(\s*["']([A-Za-z0-9_]+)["']/g,
        /\bgetMessage\(\s*["']([A-Za-z0-9_]+)["']/g,
      ];
      for (const re of patterns) {
        for (const m of src.matchAll(re)) addRef(m[1], rel);
      }
    }
  }

  const usedKeys = new Set();
  for (const [key, sources] of referenced) {
    if (key.endsWith("_")) {
      const matches = [...referenceKeys].filter((k) => k.startsWith(key));
      if (!matches.length) {
        fail(`localisation prefix "${key}" in ${[...sources].join(", ")} matches no key`);
      }
      for (const k of matches) usedKeys.add(k);
      continue;
    }
    if (!referenceKeys.has(key)) {
      fail(`localisation key "${key}" used in ${[...sources].join(", ")} is missing from _locales/${referenceLocale}/messages.json`);
    }
  }
  for (const key of referenceKeys) {
    if (!referenced.has(key) && !usedKeys.has(key)) {
      fail(`localisation key "${key}" in _locales/${referenceLocale}/messages.json is never used`);
    }
  }
}

if (failures) {
  console.error(`✗ ${failures} check(s) failed`);
  process.exit(1);
}
console.log(
  `✓ syntax ok (${jsCount} JS files, ${jsonCount} JSON files) + manifest, page assets and ${localeData.size} locales verified`
);
