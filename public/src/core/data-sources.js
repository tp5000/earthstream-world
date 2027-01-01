import {localBounds,lonLatToTile} from "./geo.js?v=2";
const NOMINATIM="https://nominatim.openstreetmap.org/search";
const OVERPASS=["https://overpass.private.coffee/api/interpreter","https://overpass-api.de/api/interpreter"];
let overpassUnavailableUntil=0;
let mapApiQueue=Promise.resolve();
let lastMapApiRequestAt=0;
const LOW_POWER_MAP_PROFILE=(()=>{
  const coarse=typeof matchMedia==="function"&&matchMedia("(pointer: coarse)").matches;
  const memory=typeof navigator!=="undefined"?Number(navigator.deviceMemory)||0:0;
  const threads=typeof navigator!=="undefined"?Number(navigator.hardwareConcurrency)||0:0;
  const saveData=typeof navigator!=="undefined"&&!!navigator.connection?.saveData;
  return coarse||(memory>0&&memory<=8)||(threads>0&&threads<=8)||saveData;
})();

async function loadOSMMapBox(box){
  const task=mapApiQueue.then(async()=>{
    const wait=Math.max(0,450-(Date.now()-lastMapApiRequestAt));
    if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
    lastMapApiRequestAt=Date.now();
    const url=new URL("/api/osm-region",location.origin);
    url.searchParams.set("bbox",box.join(","));
    url.searchParams.set("profile",LOW_POWER_MAP_PROFILE?"mobile":"desktop");
    const response=await fetch(url,{headers:{"Accept":"application/json"},signal:AbortSignal.timeout(35000)});
    if(!response.ok)throw new Error("OpenStreetMap fallback returned "+response.status);
    return response.json();
  });
  mapApiQueue=task.catch(()=>{});
  return task;
}
export async function geocodePlace(query){
  const url=new URL(NOMINATIM);url.searchParams.set("q",query);url.searchParams.set("format","jsonv2");url.searchParams.set("limit","1");
  const response=await fetch(url,{headers:{"Accept":"application/json"}});
  if(!response.ok)throw new Error("Place search is temporarily unavailable.");
  const rows=await response.json();if(!rows.length)throw new Error("No matching place found.");
  return {lat:Number(rows[0].lat),lon:Number(rows[0].lon),name:rows[0].display_name};
}
export async function loadOSMRegion(origin,radius,onProgress=()=>{}){
  const b=localBounds(origin,radius),east=b.east<b.west?b.east+360:b.east;
  const boxes=east<=180?[[b.south,b.west,b.north,east]]:[[b.south,b.west,b.north,180],[b.south,-180,b.north,east-360]].filter(box=>box[3]>box[1]);
  let lastError;

  // Prefer the verified official OSM map API for these small, bounded world sectors.
  try{
    onProgress("Downloading OpenStreetMap road and building data…");
    const unique=new Map();
    for(const box of boxes){
      const data=await loadOSMMapBox([box[1],box[0],box[3],box[2]]);
      for(const element of data.elements||[])unique.set(element.type+":"+element.id,element);
    }
    if(unique.size)return {elements:[...unique.values()],source:"© OpenStreetMap contributors · Map API"};
    lastError=new Error("The OpenStreetMap map API returned an empty sector.");
  }catch(error){
    lastError=error;
  }

  // Overpass remains the backup for empty map API areas and API limit/edge cases.
  if(Date.now()>=overpassUnavailableUntil){
    let failedEndpoints=0;
    const selectors=['way["highway"]','way["building"]','way["natural"~"water|wood|scrub|heath|grassland"]','way["landuse"~"forest|shrubbery|grass|meadow|orchard|farmland|residential"]','way["leisure"~"park|garden"]','way["waterway"]','node["natural"="tree"]'];
    const query='[out:json][timeout:30];('+boxes.flatMap(box=>selectors.map(selector=>selector+"("+box.join(",")+");")).join("")+");out geom;";
    for(const endpoint of OVERPASS){
      try{
        onProgress("Trying backup OpenStreetMap data service…");
        const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded;charset=UTF-8","Accept":"application/json"},body:"data="+encodeURIComponent(query),signal:AbortSignal.timeout(10000)});
        if(!response.ok)throw new Error("Map data service returned "+response.status);
        const data=await response.json(),unique=new Map();
        for(const element of data.elements||[])unique.set(element.type+":"+element.id,element);
        if(unique.size)return {elements:[...unique.values()],source:"© OpenStreetMap contributors · Overpass"};
        lastError=new Error("Overpass returned an empty sector.");
        failedEndpoints++;
      }catch(error){lastError=error;failedEndpoints++;}
    }
    if(failedEndpoints===OVERPASS.length)overpassUnavailableUntil=Date.now()+120000;
  }
  throw new Error("OpenStreetMap data could not be loaded: "+(lastError?.message||"unknown error"));
}
const WORLDCOVER_ZOOM=13;
const worldCoverTileCache=new Map();
async function loadWorldCoverTile(x,y){
  const n=2**WORLDCOVER_ZOOM;x=((x%n)+n)%n;
  const key=x+","+y;if(worldCoverTileCache.has(key))return worldCoverTileCache.get(key);
  const task=(async()=>{
    const url="https://wmts.terrascope.be/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=esa-worldcover-map-10m-2021-v2_map&STYLE=default&FORMAT=image/png&TILEMATRIXSET=EPSG%3A3857&TILEMATRIX="+WORLDCOVER_ZOOM+"&TILEROW="+y+"&TILECOL="+x+"&TIME=2021-01-01";
    const response=await fetch(url,{signal:AbortSignal.timeout(16000)});
    if(!response.ok)throw new Error("WorldCover tile returned "+response.status);
    return createImageBitmap(await response.blob());
  })();
  worldCoverTileCache.set(key,task);
  try{
    const bitmap=await task;worldCoverTileCache.set(key,bitmap);
    while(worldCoverTileCache.size>32){const oldest=worldCoverTileCache.keys().next().value,old=worldCoverTileCache.get(oldest);worldCoverTileCache.delete(oldest);if(old&&typeof old.then!=="function")old.close?.();}
    return bitmap;
  }catch(error){worldCoverTileCache.delete(key);throw error;}
}
export async function loadWorldCover(origin,radius,size=512){
  const bounds=localBounds(origin,radius),east=bounds.east<bounds.west?bounds.east+360:bounds.east,a=lonLatToTile(bounds.west,bounds.north,WORLDCOVER_ZOOM),b=lonLatToTile(east,bounds.south,WORLDCOVER_ZOOM);
  const x0=a.x,y0=a.y,x1=b.x,y1=b.y,width=Math.max(1e-8,x1-x0),height=Math.max(1e-8,y1-y0);
  const canvas=document.createElement("canvas");canvas.width=size;canvas.height=size;
  const ctx=canvas.getContext("2d",{willReadFrequently:true});ctx.clearRect(0,0,size,size);
  const tasks=[];
  for(let x=Math.floor(x0);x<=Math.floor(x1);x++)for(let y=Math.floor(y0);y<=Math.floor(y1);y++){
    tasks.push(async()=>{
      const tile=await loadWorldCoverTile(x,y),left=Math.max(x,x0),right=Math.min(x+1,x1),top=Math.max(y,y0),bottom=Math.min(y+1,y1);
      if(right>left&&bottom>top)ctx.drawImage(tile,(left-x)*256,(top-y)*256,(right-left)*256,(bottom-top)*256,(left-x0)*size/width,(top-y0)*size/height,(right-left)*size/width,(bottom-top)*size/height);
    });
  }
  for(let i=0;i<tasks.length;i+=4)await Promise.all(tasks.slice(i,i+4).map(fn=>fn()));
  return {pixels:ctx.getImageData(0,0,size,size).data,width:size,height:size,source:"ESA WorldCover 2021 · WMTS"};
}
