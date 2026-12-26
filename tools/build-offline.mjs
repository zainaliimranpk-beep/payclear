// Build the offline copy of ADHD planner 2027. No dependencies; run with:
//   node tools/build-offline.mjs
// Produces:
//   dist-offline/ADHD-planner.html        single self-contained file (double-click to open)
//   dist-offline/adhd-planner-offline.zip ADHD-planner.html + START-HERE.txt
//   offline/ADHD-planner.html             same single file, kept in the repo for direct download
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(root, name), "utf8");

/* ---------- single-file HTML ---------- */
const css = read("styles.css");
// calc.js: drop ES module exports so it can share one inline script with app.js.
const calc = read("calc.js").replace(/^export\s+/gm, "");
// app.js: drop the import of calc.js (same script now). Service worker
// registration is already limited to http(s), so file:// never registers one.
const app = read("app.js").replace(/^import\s*\{[\s\S]*?\}\s*from\s*"\.\/calc\.js";\s*/m, "");
if (app.includes('from "./calc.js"')) throw new Error("app.js import was not removed");
const js = `${calc}\n;\n${app}`;
if (js.includes("</script")) throw new Error("inline JS contains a closing script tag");

let html = read("index.html");
// No manifest or external icons in the offline build; inline the SVG icon.
const iconSvg = read("icons/icon.svg");
const iconUri = `data:image/svg+xml,${encodeURIComponent(iconSvg)}`;
html = html
  .replace(/\s*<link rel="manifest"[^>]*>/, "")
  .replace(/\s*<link rel="apple-touch-icon"[^>]*>/, "")
  .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="${iconUri}" type="image/svg+xml">`)
  .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>\n${css}\n</style>`)
  .replace(/<script type="module" src="app\.js"><\/script>/,
    () => `<script type="module">\n${js}\n</script>`);
// Only real resource tags count; href= inside JS template strings is app UI.
const head = html.split("</head>")[0];
if (/<link[^>]+href="(?!data:)[^"]*"/.test(head) || /<script[^>]+src=/.test(html)) {
  throw new Error("offline HTML still references an external file");
}
html = html.replace(/<title>[^<]*<\/title>/, "<title>ADHD planner 2027 (offline) — safe to spend today</title>");

mkdirSync(join(root, "dist-offline"), { recursive: true });
mkdirSync(join(root, "offline"), { recursive: true });
writeFileSync(join(root, "dist-offline", "ADHD-planner.html"), html);
writeFileSync(join(root, "offline", "ADHD-planner.html"), html);

/* ---------- minimal zip writer (deflate) ---------- */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  // Fixed timestamp (2026-12-23) so rebuilds are byte-stable.
  const dosTime = 0, dosDate = ((2026 - 1980) << 9) | (12 << 5) | 23;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, compressed);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(dosTime, 12);
    entry.writeUInt16LE(dosDate, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

const zipBuf = zip([
  { name: "ADHD-planner.html", data: Buffer.from(html, "utf8") },
  { name: "START-HERE.txt", data: Buffer.from(read("docs/START-HERE.txt"), "utf8") },
]);
writeFileSync(join(root, "dist-offline", "adhd-planner-offline.zip"), zipBuf);

console.log(`ADHD-planner.html  ${Buffer.byteLength(html)} bytes`);
console.log(`adhd-planner-offline.zip  ${zipBuf.length} bytes`);
