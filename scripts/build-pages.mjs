import {cp, mkdir, readFile, rename, rm, writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {dirname, join, resolve, sep} from "node:path";

const root = process.cwd();
const output = join(root, "public");
const origin = (process.env.EARTHSTREAM_ASSET_ORIGIN || "https://earthstream-world.hatchable.site").replace(/\/$/, "");
const assets = JSON.parse(await readFile(join(root, "scripts/assets.json"), "utf8"));

await rm(output, {recursive:true, force:true});
await mkdir(output, {recursive:true});
await cp(join(root, "index.html"), join(output, "index.html"));
await cp(join(root, "styles.css"), join(output, "styles.css"));
await cp(join(root, "src"), join(output, "src"), {recursive:true});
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
async function fetchAsset(entry) {
  const [relativePath, expectedBytes] = entry;
  const target = resolve(output, relativePath);
  if (!target.startsWith(output + sep)) throw new Error("Unsafe asset path: " + relativePath);
  await mkdir(dirname(target), {recursive:true});
  const url = origin + "/" + relativePath.split("/").map(encodeURIComponent).join("/");
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(url, {headers:{"Accept":"image/jpeg, application/octet-stream"}});
      if (!response.ok) {
        const error = new Error("Asset request failed (" + response.status + "): " + relativePath);
        if (response.status !== 429 && response.status < 500) throw error;
        lastError = error;
      } else {
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.byteLength !== expectedBytes) throw new Error("Asset size mismatch for " + relativePath + ": expected " + expectedBytes + ", received " + bytes.byteLength);
        const temp = target + ".part";
        await writeFile(temp, bytes);
        await rename(temp, target);
        completed++;
        if (completed % 10 === 0 || completed === assets.length) console.log("Restored " + completed + "/" + assets.length + " V75 assets");
        return;
      }
    } catch (error) {
      lastError = error;
      if (/Asset size mismatch|Unsafe asset path|Asset request failed \(404\)/.test(error.message)) throw error;
    }
    if (attempt < 3) await sleep([5000, 15000, 30000][attempt]);
  }
  throw lastError || new Error("Unable to download " + relativePath);
}

async function worker() {
  while (true) {
    const index = cursor++;
    if (index >= assets.length) return;
    await fetchAsset(assets[index]);
  }
}
await Promise.all(Array.from({length:concurrency}, worker));
console.log("Cloudflare Pages output prepared: " + assets.length + " assets (" + assets.reduce((sum, item) => sum + item[1], 0) + " bytes).");