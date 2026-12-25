/**
 * Packages the extension into release-ready zips for GitHub Releases.
 *
 *   node tools/package-zip.mjs                    → Chrome + Firefox zips
 *   node tools/package-zip.mjs --target chrome    → Chrome only
 *   node tools/package-zip.mjs --target firefox   → Firefox only
 *   node tools/package-zip.mjs --out foo.zip      → custom name (single target)
 *
 * Pure Node: shells out to the system `zip`, so there is no dependency to install.
 * `manifest.json` sits at the archive root, otherwise Chrome refuses to load it.
 *
 * Only runtime files are shipped (manifest, LICENSE, src/, _locales/). Docs,
 * tests, tools and CI config stay out of the release package. The Firefox build
 * injects the gecko-specific manifest block; the Chrome manifest stays free of
 * keys Chrome does not recognise.
 */

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");

const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));

/** Root entries that are part of the distributed extension. */
const SHIP_ROOTS = ["manifest.json", "LICENSE", "src", "_locales"];

/** Firefox-only manifest additions. Kept out of manifest.json so Chrome never
 *  sees an unrecognised key. The GUID gives this GitHub-distributed add-on a
 *  stable identity (also required if it is ever signed or listed on
 *  addons.mozilla.org); the placeholder localhost id is gone. */
const FIREFOX_SETTINGS = {
  gecko: {
    id: "{9c5a7d0e-6f0c-4f8c-9a8e-7b1c2d3e4f50}",
    strict_min_version: "121.0",
    data_collection_permissions: { required: ["none"] },
  },
};

/** Validate the manifest and every path it references. */
function verifyManifest(m, target) {
  if (m.manifest_version !== 3) {
    throw new Error(`manifest_version must be 3 (got ${m.manifest_version})`);
  }
  if (!/^\d+(\.\d+){1,3}$/.test(String(m.version || ""))) {
    throw new Error(`invalid version: ${m.version}`);
  }
  const referenced = [
    ...Object.values(m.icons || {}),
    ...Object.values(m.action?.default_icon || {}),
    ...(m.action?.default_popup ? [m.action.default_popup] : []),
    ...(m.background?.service_worker ? [m.background.service_worker] : []),
    ...(m.background?.scripts || []),
    ...(m.content_scripts || []).flatMap((cs) => [...(cs.js || []), ...(cs.css || [])]),
  ];
  const missing = referenced.filter((rel) => !existsSync(join(ROOT, rel)));
  if (missing.length) {
    throw new Error("manifest.json points at files that do not exist:\n  " + missing.join("\n  "));
  }
  if (!m.icons || !m.icons["128"]) {
    throw new Error("manifest.json must declare a 128px icon");
  }
  if (target === "chrome" && m.browser_specific_settings) {
    throw new Error("Chrome manifest must not contain browser_specific_settings");
  }
  return referenced.length;
}

function collectFrom(rootEntry, acc = []) {
  const full = join(ROOT, rootEntry);
  if (!existsSync(full)) return acc;
  const st = statSync(full);
  if (st.isFile()) {
    acc.push(rootEntry);
    return acc;
  }
  const walk = (relDir) => {
    for (const entry of readdirSync(join(ROOT, relDir)).sort()) {
      if (entry === ".DS_Store" || entry === "Thumbs.db") continue;
      const rel = join(relDir, entry);
      const s = statSync(join(ROOT, rel));
      if (s.isDirectory()) walk(rel);
      else acc.push(rel);
    }
  };
  // statSync above already proved this is a directory; walk its contents.
  walk(rootEntry);
  return acc;
}

/** Build one target into `stagingDir`, returning shipped file paths. */
function stageTarget(target, stagingDir) {
  const files = [];
  for (const rootEntry of SHIP_ROOTS) collectFrom(rootEntry, files);

  for (const rel of files) {
    const dest = join(stagingDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(ROOT, rel), dest);
  }

  let outManifest = manifest;
  if (target === "firefox") {
    outManifest = {
      ...manifest,
      background: {
        scripts: ["src/shared/defaults.js", "src/background/service-worker.js"],
      },
      browser_specific_settings: FIREFOX_SETTINGS,
    };
  }
  writeFileSync(join(stagingDir, "manifest.json"), JSON.stringify(outManifest, null, 2) + "\n");
  return files;
}

function zipTarget(target, outName) {
  const refCount = verifyManifest(manifest, target);
  const staging = mkdtempSync(join(tmpdir(), "wa-web-tweaks-build-"));
  try {
    const files = stageTarget(target, staging);
    const outPath = resolve(ROOT, outName);
    rmSync(outPath, { force: true });
    execFileSync("zip", ["-r", "-9", "-q", "-X", outPath, ...files, "manifest.json"], {
      cwd: staging,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const kb = Math.round(statSync(outPath).size / 1024);
    console.log(
      `✓ ${target.padEnd(7)} ${relative(ROOT, outPath)} — ${files.length} runtime files, ${kb} KB (v${manifest.version}, ${refCount} manifest refs checked)`
    );
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

let target = "all";
let outName = null;
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === "--target") {
    target = process.argv[++i];
    if (!["chrome", "firefox", "all"].includes(target)) {
      console.error(`✗ unknown target "${target}" (use chrome, firefox or all)`);
      process.exit(1);
    }
  } else if (arg === "--out") {
    outName = process.argv[++i];
  } else if (arg === "--help" || arg === "-h") {
    console.log("usage: node tools/package-zip.mjs [--target chrome|firefox|all] [--out name.zip]");
    process.exit(0);
  } else {
    console.error(`✗ unknown argument "${arg}"`);
    process.exit(1);
  }
}

if (outName && target === "all") {
  console.error("✗ --out needs a single --target (chrome or firefox)");
  process.exit(1);
}

const targets = target === "all" ? ["chrome", "firefox"] : [target];
for (const t of targets) {
  const defaultName =
    t === "chrome"
      ? `wa-web-tweaks-${manifest.version}.zip`
      : `wa-web-tweaks-${manifest.version}-firefox.zip`;
  try {
    zipTarget(t, outName || defaultName);
  } catch (err) {
    console.error("✗ " + (err && err.message ? err.message : err));
    process.exit(1);
  }
}
