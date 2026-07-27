// Copies committed runtime assets into dist so the Railway image (which ships only
// dist + node_modules) can serve them. Safe when assets are absent (dev clones that
// never ran the bundler) — the HTTP route 404s with a clear message instead.
import { cpSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(here, "..", "assets");
const target = path.resolve(here, "..", "dist", "assets");

if (existsSync(source)) {
  cpSync(source, target, { recursive: true });
  console.log("copied assets/ -> dist/assets/");
}
