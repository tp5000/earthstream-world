import {test} from "node:test";
import assert from "node:assert/strict";
import {onRequestGet} from "../functions/api/osm-region.js";
test("rejects invalid and oversized bounding boxes",async()=>{
  for(const bbox of ["bad","0,0,1,1","181,0,182,1"]){
    const r=await onRequestGet({request:new Request("https://example.com/api/osm-region?bbox="+bbox)});
    assert.equal(r.status,400);
    assert.equal(r.headers.get("cache-control"),"no-store");
  }
});
test("returns transformed map data with shared-cache headers",async()=>{
  const original=globalThis.fetch;
  globalThis.fetch=async()=>Response.json({elements:[{type:"node",id:1,lat:1,lon:1},{type:"node",id:2,lat:1.001,lon:1.001},{type:"way",id:3,nodes:[1,2],tags:{highway:"residential"}}]});
  try {
    const r=await onRequestGet({request:new Request("https://example.com/api/osm-region?bbox=1,1,1.01,1.01&profile=mobile")});
    assert.equal(r.status,200);
    assert.match(r.headers.get("cache-control"),/s-maxage=3600/);
    const data=await r.json();
    assert.equal(data.elements[0].id,3);
    assert.equal(data.source,"© OpenStreetMap contributors");
  } finally { globalThis.fetch=original; }
});
test("upstream failures return uncached 502",async()=>{
  const original=globalThis.fetch;
  globalThis.fetch=async()=>new Response("",{status:429});
  try {
    const r=await onRequestGet({request:new Request("https://example.com/api/osm-region?bbox=1,1,1.01,1.01")});
    assert.equal(r.status,502);
    assert.equal(r.headers.get("cache-control"),"no-store");
    assert.equal(r.headers.get("retry-after"),"60");
  } finally { globalThis.fetch=original; }
});

test("reuses a snapped region response for nearby bounding boxes",async()=>{
  const originalFetch=globalThis.fetch;
  const originalCaches=globalThis.caches;
  const store=new Map();
  let upstreamCalls=0;
  globalThis.caches={default:{
    match:async request=>store.get(request.url)?.clone()||null,
    put:async(request,response)=>{store.set(request.url,response.clone());}
  }};
  globalThis.fetch=async()=>{
    upstreamCalls++;
    return Response.json({elements:[
      {type:"node",id:1,lat:1,lon:1},
      {type:"node",id:2,lat:1.001,lon:1.001},
      {type:"way",id:3,nodes:[1,2],tags:{highway:"residential"}}
    ]});
  };
  try {
    const first=await onRequestGet({request:new Request("https://example.com/api/osm-region?bbox=1.001,1.001,1.011,1.011&profile=mobile")});
    assert.equal(first.status,200);
    await first.json();
    const second=await onRequestGet({request:new Request("https://example.com/api/osm-region?bbox=1.002,1.002,1.012,1.012&profile=mobile")});
    assert.equal(second.status,200);
    await second.json();
    assert.equal(upstreamCalls,1);
  } finally {
    globalThis.fetch=originalFetch;
    if(originalCaches===undefined) delete globalThis.caches;
    else globalThis.caches=originalCaches;
  }
});
