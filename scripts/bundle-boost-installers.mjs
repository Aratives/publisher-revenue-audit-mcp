// Regenerates assets/boost/<cdn>.tgz from a local unblocker checkout. Maintainer-run
// whenever the installers change (they live in the unblocker repo — the single source
// of truth); the tarballs are committed here so Railway builds need no cross-repo
// access. Uses the system tar (present on Windows 10+, macOS, Linux).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const unblockerDir = path.resolve(process.env.UNBLOCKER_DIR || path.join(here, "..", "..", "unblocker"));
const outDir = path.resolve(here, "..", "assets", "boost");

const SOURCES = { cloudflare: "boost", aws: "boost-aws", fastly: "boost-fastly" };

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
