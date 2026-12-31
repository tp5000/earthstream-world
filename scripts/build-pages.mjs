import {mkdir, readFile, rename, rm, writeFile} from "node:fs/promises";
import {dirname, join, resolve, sep} from "node:path";

const root = process.cwd();
const output = join(root, "public");
const origin = (process.env.EARTHSTREAM_ASSET_ORIGIN || "https://earthstream-world.hatchable.site").replace(/\/$/, "");
const files = JSON.parse(await readFile(join(root, "scripts/assets.json"), "utf8"));

await rm(output, {recursive:true, force:true});
await mkdir(output, {recursive:true});
await writeFile(join(output, "_headers"), [
  "/assets/*",
  "  Cache-Control: public, max-age=31536000, immutable",
  "",
  "/src/*",
  "  Cache-Control: public, max-age=300",
  "",
  "/*.html",
  "  Cache-Control: public, max-age=0, must-revalidate",
  ""
].join("\n"));

let cursor = 0;
let completed = 0;
const concurrency = 3;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function fetchFile(entry) {
  const [relativePath, expectedBytes] = entry;
  const target = resolve(output, relativePath);
  if (!target.startsWith(output + sep)) throw new Error("Unsafe path: " + relativePath);
  await mkdir(dirname(target), {recursive:true});
  const url = origin + "/" + relativePath.split("/").map(encodeURIComponent).join("/");
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(url, {headers:{"Accept":"*/*"}});
      if (!response.ok) {
        const error = new Error("Request failed (" + response.status + "): " + relativePath);
        if (response.status !== 429 && response.status < 500) throw error;
        lastError = error;
      } else {
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.byteLength !== expectedBytes) {
          throw new Error("Size mismatch for " + relativePath + ": expected " + expectedBytes + ", received " + bytes.byteLength);
        }
        const temp = target + ".part";
        await writeFile(temp, bytes);
        await rename(temp, target);
        completed++;
        if (completed % 10 === 0 || completed === files.length) {
          console.log("Restored " + completed + "/" + files.length + " size-verified V75 files");
        }
        return;
      }
    } catch (error) {
      lastError = error;
      if (/Size mismatch|Unsafe path|Request failed \(404\)/.test(error.message)) throw error;
    }
    if (attempt < 3) await sleep([5000, 15000, 30000][attempt]);
  }
  throw lastError || new Error("Unable to restore " + relativePath);
}
async function worker() {
  while (true) {
    const index = cursor++;
    if (index >= files.length) return;
    await fetchFile(files[index]);
  }
}
await Promise.all(Array.from({length:concurrency}, worker));
console.log("Cloudflare Pages output ready: " + files.length + " size-verified V75 files (" +
  files.reduce((sum, item) => sum + item[1], 0) + " bytes).");
