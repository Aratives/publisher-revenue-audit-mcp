// Regenerates assets/boost/<cdn>.tgz from a local unblocker checkout. Maintainer-run
// whenever the installers change (they live in the unblocker repo — the single source
// of truth); the tarballs are committed here so Railway builds need no cross-repo
// access. Uses the system tar (present on Windows 10+, macOS, Linux).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const unblockerDir = path.resolve(process.env.UNBLOCKER_DIR || path.join(here, "..", "..", "unblocker"));
const outDir = path.resolve(here, "..", "assets", "boost");

// CDN installer bundles (tarballs, extracted into the publisher's work dir by the CLI).
const SOURCES = { cloudflare: "boost", aws: "boost-aws", fastly: "boost-fastly" };

// WordPress ships as a ZIP instead: that is the only format Plugins -> Add New -> Upload
// accepts, and it must contain the PLUGIN FOLDER (not its contents) or WordPress rejects it.
const WORDPRESS_SOURCE = "wordpress";
const WORDPRESS_PLUGIN_DIR = "unblocker-boost";

mkdirSync(outDir, { recursive: true });
for (const [cdn, folder] of Object.entries(SOURCES)) {
  const source = path.join(unblockerDir, folder);
  if (!existsSync(source)) {
    console.error(`Missing installer source ${source} — set UNBLOCKER_DIR to your unblocker checkout.`);
    process.exit(1);
  }
  // Tar the folder CONTENTS so extraction lands directly in the user's work dir.
  // -f gets a relative name (cwd: outDir): MSYS GNU tar reads "C:\..." as a remote host.
  const result = spawnSync(
    "tar",
    ["-czf", `${cdn}.tgz`, "--exclude", "node_modules", "--exclude", "package-lock.json", "--exclude", ".wrangler", "-C", source, "."],
    { stdio: "inherit", cwd: outDir },
  );
  if (result.status !== 0) process.exit(result.status || 1);
  console.log(`bundled ${folder} -> assets/boost/${cdn}.tgz`);
}

// --- WordPress plugin zip -------------------------------------------------------------
// The plugin deploys the SAME Cloudflare worker from WP Admin, so it carries its own copy of
// the edge sources; packaging them here keeps that copy in lockstep with the CDN bundles
// (the treasury default lives in edge/x402.js, so a stale zip would ship an old receiver).
const wordpressSource = path.join(unblockerDir, WORDPRESS_SOURCE);
const pluginSource = path.join(wordpressSource, WORDPRESS_PLUGIN_DIR);
if (!existsSync(pluginSource)) {
  console.error(`Missing WordPress plugin source ${pluginSource} — set UNBLOCKER_DIR to your unblocker checkout.`);
  process.exit(1);
}
// Zip the FOLDER (cwd = wordpress/) so the archive contains unblocker-boost/… as WP requires.
// Written with bsdtar's zip support (`-a` picks the format from the extension), NOT
// PowerShell's Compress-Archive: that writes entry names with BACKSLASH separators, which
// violates the ZIP spec and makes Linux unzippers (i.e. every WordPress host) warn or
// mis-nest the plugin folder. bsdtar ships in Windows 10+ System32 and is the default `tar`
// on macOS; on Linux CI `zip` is the reliable one.
const zipTarget = path.join(outDir, "wordpress.zip");
if (existsSync(zipTarget)) rmSync(zipTarget);
const zipResult =
  process.platform === "linux"
    ? spawnSync("zip", ["-rq", zipTarget, WORDPRESS_PLUGIN_DIR, "-x", "*/node_modules/*"], {
        stdio: "inherit",
        cwd: wordpressSource,
      })
    : spawnSync(
        // Absolute path with FORWARD slashes on Windows: a bare `tar` resolves to Git Bash's
        // GNU tar, which cannot write zip at all, and a backslash literal here would be read
        // as escape sequences (\t became a tab).
        process.platform === "win32" ? "C:/Windows/System32/tar.exe" : "tar",
        ["-a", "-c", "-f", zipTarget, WORDPRESS_PLUGIN_DIR],
        { stdio: "inherit", cwd: wordpressSource },
      );
if (zipResult.status !== 0) process.exit(zipResult.status || 1);
console.log(`bundled ${WORDPRESS_SOURCE}/${WORDPRESS_PLUGIN_DIR} -> assets/boost/wordpress.zip`);

// Update feed for the self-hosted plugin, served at /boost/installers/wordpress/version.json.
// Read out of the plugin header rather than kept as its own constant: WordPress compares the
// feed's version against that same header, so any second source of truth would eventually
// offer publishers an "update" to the version they already run, forever.
const mainPluginFile = readFileSync(path.join(pluginSource, "unblocker-boost.php"), "utf8");
const versionMatch = /^\s*\*\s*Version:\s*(\S+)/m.exec(mainPluginFile);
if (!versionMatch) {
  console.error("Could not read Version from unblocker-boost.php header — the update feed would be wrong.");
  process.exit(1);
}
const requiresMatch = /^\s*\*\s*Requires at least:\s*(\S+)/m.exec(mainPluginFile);
const requiresPhpMatch = /^\s*\*\s*Requires PHP:\s*(\S+)/m.exec(mainPluginFile);
writeFileSync(
  path.join(outDir, "wordpress.version.json"),
  `${JSON.stringify(
    {
      slug: "unblocker-boost",
      plugin: "unblocker-boost/unblocker-boost.php",
      version: versionMatch[1],
      requires: requiresMatch?.[1] ?? "5.8",
      requires_php: requiresPhpMatch?.[1] ?? "7.4",
      sha256: createHash("sha256").update(readFileSync(zipTarget)).digest("hex"),
    },
    null,
    2,
  )}\n`,
);
console.log(`wrote assets/boost/wordpress.version.json (plugin version ${versionMatch[1]})`);

// Run the unblocker repo's parity gate against what we just built. It is the thing that reads
// INSIDE the zip — treasury constant, entry nesting, feed-vs-header version — and running it
// here means a drifted artifact fails at build time instead of being discovered in the field.
// Non-fatal when the script is absent (an older unblocker checkout); loud when it fails.
const parityScript = path.join(unblockerDir, "scripts", "check-x402-parity.mjs");
if (existsSync(parityScript)) {
  const parity = spawnSync(process.execPath, [parityScript], { stdio: "inherit" });
  if (parity.status !== 0) {
    console.error("x402 parity check FAILED against the bundles just written — do not ship these.");
    process.exit(parity.status || 1);
  }
} else {
  console.warn(`Skipped x402 parity check: ${parityScript} not found.`);
}
