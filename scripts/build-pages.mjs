import {mkdir, readFile, rename, rm, writeFile} from "node:fs/promises";
import {dirname, join, resolve, sep} from "node:path";

const root = process.cwd();
const output = join(root, "public");
const origin = (process.env.EARTHSTREAM_ASSET_ORIGIN || "https://earthstream-world.hatchable.site").replace(/\/$/, "");
const files = JSON.parse(await readFile(join(root, "scripts/assets.json"), "utf8"));

// Keep uploaded V75 assets; validate each against the manifest before reuse.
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
  try { const local = await readFile(target); if (local.byteLength === expectedBytes) { completed++; return; } } catch {}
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

// Add a shared client cooldown after OSM refusal. This prevents each streamed
// chunk from retrying the same upstream service during a rate-limit window.
const nl = String.fromCharCode(10);
const dataSourcePath = join(output, 'src/core/data-sources.js');
let dataSource = await readFile(dataSourcePath, 'utf8');
const oldState = ['let overpassUnavailableUntil=0;', 'let mapApiQueue=Promise.resolve();', 'let lastMapApiRequestAt=0;'].join(nl);
const newState = oldState + nl + 'let mapApiCooldownUntil=0;';
if (!dataSource.includes(oldState)) throw new Error('V75 OSM state marker changed; refusing an unsafe cooldown patch.');
dataSource = dataSource.replace(oldState, newState);
const oldWait = '    const wait=Math.max(0,450-(Date.now()-lastMapApiRequestAt));';
const newWait = [
  '    if(Date.now()<mapApiCooldownUntil){const error=new Error("Map data service is cooling down.");error.status=503;throw error;}',
  oldWait
].join(nl);
if (!dataSource.includes(oldWait)) throw new Error('V75 OSM request queue marker changed; refusing an unsafe cooldown patch.');
dataSource = dataSource.replace(oldWait, newWait);
const oldFetch = [
  '    const response=await fetch(url,{headers:{"Accept":"application/json"},signal:AbortSignal.timeout(35000)});',
  '    if(!response.ok)throw new Error("OpenStreetMap fallback returned "+response.status);',
  '    return response.json();'
].join(nl);
const newFetch = [
  '    const response=await fetch(url,{headers:{"Accept":"application/json"},signal:AbortSignal.timeout(35000)});',
  '    if(!response.ok){',
  '      const status=response.status;',
  '      if(status===429||status===502||status===503){',
  '        const retryAfter=Number(response.headers.get("Retry-After"));',
  '        const cooldown=Number.isFinite(retryAfter)&&retryAfter>0?Math.min(300000,Math.max(60000,retryAfter*1000)):60000;',
  '        mapApiCooldownUntil=Math.max(mapApiCooldownUntil,Date.now()+cooldown);',
  '      }',
  '      const error=new Error("OpenStreetMap fallback returned "+status);error.status=status;throw error;',
  '    }',
  '    return response.json();'
].join(nl);
if (!dataSource.includes(oldFetch)) throw new Error('V75 OSM fetch marker changed; refusing an unsafe cooldown patch.');
dataSource = dataSource.replace(oldFetch, newFetch);
const oldCatch = [
  '  }catch(error){',
  '    lastError=error;',
  '  }',
  '',
  '  // Overpass remains the backup for empty map API areas and API limit/edge cases.'
].join(nl);
const newCatch = [
  '  }catch(error){',
  '    lastError=error;',
  '    if(error.status===429||error.status===502||error.status===503||Date.now()<mapApiCooldownUntil){',
  '      const paused=Math.max(1,Math.ceil((mapApiCooldownUntil-Date.now())/1000));',
  '      throw new Error("OpenStreetMap is temporarily busy; additional region requests paused for "+paused+"s.");',
  '    }',
  '  }',
  '',
  '  // Overpass remains the backup for empty map API areas and API limit/edge cases.'
].join(nl);
if (!dataSource.includes(oldCatch)) throw new Error('V75 OSM fallback marker changed; refusing an unsafe cooldown patch.');
dataSource = dataSource.replace(oldCatch, newCatch);
await writeFile(dataSourcePath, dataSource);
console.log('Applied shared 60-second OSM retry cooldown after 429/502/503 responses.');
console.log('Cloudflare Pages output ready: ' + files.length + ' size-verified V75 files (' +
  files.reduce((sum, item) => sum + item[1], 0) + ' bytes).');
