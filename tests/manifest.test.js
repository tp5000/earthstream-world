import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("V75 Pages manifest includes all tracked public files with valid sizes",async()=>{
  const files=JSON.parse(await readFile(new URL("../scripts/assets.json",import.meta.url),"utf8"));
  const paths=files.map(([path])=>path);
  assert.equal(files.length,101);
  assert.equal(new Set(paths).size,paths.length,"paths must be unique");
  assert.ok(files.every(([path,size])=>typeof path==="string"&&!path.startsWith("/")&&!path.split("/").includes("..")&&Number.isSafeInteger(size)&&size>0));
  assert.ok(paths.includes("index.html"));
  assert.ok(paths.includes("styles.css"));
  assert.ok(paths.includes("src/core/data-sources.js"));
  assert.ok(paths.includes("assets/characters/man-in-bomber-jacket.glb"));
  assert.ok(paths.filter(path=>path.startsWith("assets/")).length===82);
  assert.equal(files.reduce((sum,[,size])=>sum+size,0),142916983);
});