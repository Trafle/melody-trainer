// node tools/stamp.mjs          writes the version (a hash of all files) and the file list into public/sw.js
// node tools/stamp.mjs --check  fails when that wasn't done after the last change
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public"), sw = path.join(root, "sw.js");
// sw.js can't contain its own hash; songs.json is only there for copies of the first version; the big icons are for installing.
const SKIP = new Set(["sw.js", "songs.json", "fonts/OFL.txt", "icon-180.png", "icon-512.png", "icon-maskable.png"]);
const files = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(root, path.join(f.parentPath, f.name)).replaceAll("\\", "/")).filter((f) => !SKIP.has(f)).sort();
const hash = createHash("sha256");
for (const f of files) hash.update(f + "\n").update(fs.readFileSync(path.join(root, f)));

const now = fs.readFileSync(sw, "utf8");
const list = ["./", ...files.filter((f) => f !== "index.html")];
const fresh = now.replace(/const VERSION = .*;/, `const VERSION = "${hash.digest("hex").slice(0, 12)}";`).replace(/const FILES = .*;/, `const FILES = ${JSON.stringify(list).replaceAll(",", ", ")};`);
if (process.argv.includes("--check")) { if (fresh !== now) { console.error("public/sw.js is out of date: run node tools/stamp.mjs"); process.exit(1); } }
else fs.writeFileSync(sw, fresh);
