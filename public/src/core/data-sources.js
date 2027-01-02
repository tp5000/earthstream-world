import {localBounds,lonLatToTile} from "./geo.js?v=2";
import {loadOvertureBuildings} from "./overture-data.js?v=1";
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

const MICROSOFT_MAX_ADDITIONAL_BUILDINGS=LOW_POWER_MAP_PROFILE?180:360;
const METERS_PER_DEGREE=111320;
function buildingBounds(geometry){
  if(!Array.isArray(geometry)||geometry.length<4)return null;
  let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity,lon=0,lat=0,count=0;
  for(const point of geometry){
    const x=Number(point.lon),y=Number(point.lat);
    if(!Number.isFinite(x)||!Number.isFinite(y))return null;
    west=Math.min(west,x);east=Math.max(east,x);south=Math.min(south,y);north=Math.max(north,y);
    lon+=x;lat+=y;count++;
  }
  if(!count)return null;
  const centreLon=lon/count,centreLat=lat/count;
  const width=(east-west)*METERS_PER_DEGREE*Math.cos(centreLat*Math.PI/180);
  const height=(north-south)*METERS_PER_DEGREE;
  return {west,south,east,north,centreLon,centreLat,area:Math.max(0,width*height)};
}
function overlapRatio(a,b){
  const width=Math.max(0,Math.min(a.east,b.east)-Math.max(a.west,b.west));
  const height=Math.max(0,Math.min(a.north,b.north)-Math.max(a.south,b.south));
  const intersection=width*height;
  const areaA=Math.max(1e-12,(a.east-a.west)*(a.north-a.south));
  const areaB=Math.max(1e-12,(b.east-b.west)*(b.north-b.south));
  return intersection/Math.min(areaA,areaB);
}
function sameBuildingFootprint(a,b){
  if(overlapRatio(a,b)<.78)return false;
  const latitude=(a.centreLat+b.centreLat)*.5*Math.PI/180;
  const dx=(a.centreLon-b.centreLon)*METERS_PER_DEGREE*Math.cos(latitude);
  const dy=(a.centreLat-b.centreLat)*METERS_PER_DEGREE;
  const tolerance=Math.max(2.5,Math.min(7,Math.sqrt(Math.max(1,Math.min(a.area,b.area)))*.12));
  return Math.hypot(dx,dy)<=tolerance;
}
function microsoftPolygon(feature){
  const geometry=feature?.geometry;
  if(!geometry||!Array.isArray(geometry.coordinates))return null;
  let polygons=[];
  if(geometry.type==="Polygon")polygons=[geometry.coordinates];
  else if(geometry.type==="MultiPolygon")polygons=geometry.coordinates;
  else return null;
  const rings=polygons.map(polygon=>polygon?.[0]).filter(ring=>Array.isArray(ring)&&ring.length>=4);
  if(!rings.length)return null;
  rings.sort((a,b)=>{
    const bounds=ring=>{const xs=ring.map(p=>Number(p[0])),ys=ring.map(p=>Number(p[1]));return (Math.max(...xs)-Math.min(...xs))*(Math.max(...ys)-Math.min(...ys));};
    return bounds(b)-bounds(a);
  });
  const ring=rings[0],points=[];
  for(const coordinate of ring){
    const lon=Number(coordinate?.[0]),lat=Number(coordinate?.[1]);
    if(!Number.isFinite(lon)||!Number.isFinite(lat))return null;
    points.push({lon,lat});
  }
  if(points.length<4)return null;
  const first=points[0],last=points[points.length-1];
  if(Math.hypot(first.lon-last.lon,first.lat-last.lat)>1e-8)points.push({...first});
  return points;
}
function insideAnyBox(bounds,boxes){
  return boxes.some(([south,west,north,east])=>
    bounds.east>=west&&bounds.west<=east&&bounds.north>=south&&bounds.south<=north);
}
async function readMicrosoftGzip(url,boxes,existingBounds,seen,maxCount){
  const proxy=new URL("/api/microsoft-tile",location.origin);
  proxy.searchParams.set("url",url);
  const response=await fetch(proxy,{headers:{"Accept":"application/gzip"},signal:AbortSignal.timeout(25000)});
  if(!response.ok)throw new Error("Microsoft footprint tile returned "+response.status);
  const compressed=await response.arrayBuffer();
  if(!compressed.byteLength||compressed.byteLength>32*1024*1024)throw new Error("Microsoft footprint tile is outside the safe size limit.");
  if(typeof DecompressionStream!=="function")throw new Error("Gzip decompression is unavailable in this browser.");
  const stream=new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream());
  const reader=stream.getReader(),elements=[];
  let pending="",lineNumber=0;
  const acceptLine=line=>{
    lineNumber++;
    if(!line.trim()||elements.length>=maxCount)return;
    let feature;
    try{feature=JSON.parse(line);}catch{return;}
    const points=microsoftPolygon(feature);if(!points)return;
    const bounds=buildingBounds(points);if(!bounds||!insideAnyBox(bounds,boxes))return;
    for(const existing of existingBounds)if(sameBuildingFootprint(bounds,existing))return;
    const key=[bounds.centreLon.toFixed(5),bounds.centreLat.toFixed(5),
      Math.round(bounds.area/4)].join(":");
    if(seen.has(key))return;
    for(const accepted of elements){
      if(sameBuildingFootprint(bounds,accepted._bounds))return;
    }
    seen.add(key);
    const properties=feature.properties||{};
    const height=properties.height===null||properties.height===undefined?NaN:Number(properties.height);
    const confidence=properties.confidence===null||properties.confidence===undefined?NaN:Number(properties.confidence);
    const tags={
      building:"yes",
      source:"Microsoft Global ML Building Footprints"
    };
    if(Number.isFinite(height)&&height>0&&height<500)tags.height=String(height);
    if(Number.isFinite(confidence)&&confidence>=0)tags["microsoft:confidence"]=String(confidence);
    elements.push({
      type:"way",
      id:"microsoft:"+key,
      tags,
      geometry:points,
      nodeIds:[],
      _bounds:bounds
    });
  };
  try{
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      pending+=value;
      let newline;
      while((newline=pending.indexOf("\n"))>=0){
        const line=pending.slice(0,newline).replace(/\r$/,"");
        pending=pending.slice(newline+1);
        acceptLine(line);
        if(elements.length>=maxCount){await reader.cancel();break;}
      }
      if(elements.length>=maxCount)break;
    }
    if(elements.length<maxCount&&pending.trim())acceptLine(pending);
  }finally{reader.releaseLock();}
  return elements;
}
async function loadMicrosoftBuildings(boxes,osmElements,onProgress=()=>{}){
  try{
    if(!boxes?.length)return {elements:[],files:0};
    onProgress("Checking supplemental Microsoft building footprints…");
    const filesByUrl=new Map();
    for(const box of boxes){
      const west=box[1],south=box[0],east=box[3],north=box[2];
      const endpoint=new URL("/api/microsoft-index",location.origin);
      endpoint.searchParams.set("bbox",[west,south,east,north].join(","));
      endpoint.searchParams.set("profile",LOW_POWER_MAP_PROFILE?"mobile":"desktop");
      const response=await fetch(endpoint,{headers:{"Accept":"application/json"},signal:AbortSignal.timeout(7000)});
      if(!response.ok)throw new Error("Microsoft footprint index returned "+response.status);
      const index=await response.json();
      for(const file of index.files||[])if(file.url)filesByUrl.set(file.url,file);
    }
    const files=[...filesByUrl.values()].slice(0,8);
    if(!files.length)return {elements:[],files:0};
    const existingBounds=[];
    for(const element of osmElements||[]){
      if(element.type==="way"&&element.tags?.building){
        const bounds=buildingBounds(element.geometry||[]);
        if(bounds)existingBounds.push(bounds);
      }
    }
    const seen=new Set(),supplemental=[];
    for(let start=0;start<files.length&&supplemental.length<MICROSOFT_MAX_ADDITIONAL_BUILDINGS;start+=2){
      const batch=files.slice(start,start+2);
      const remaining=Math.max(1,Math.ceil((MICROSOFT_MAX_ADDITIONAL_BUILDINGS-supplemental.length)/batch.length));
      const results=await Promise.all(batch.map(async file=>{
        try{return await readMicrosoftGzip(file.url,boxes,existingBounds,seen,remaining);}
        catch(error){console.info("Microsoft footprint tile skipped:",file.quadKey,error?.message||error);return [];}
      }));
      for(const result of results){
        for(const feature of result){
          delete feature._bounds;
          supplemental.push(feature);
          if(supplemental.length>=MICROSOFT_MAX_ADDITIONAL_BUILDINGS)break;
        }
      }
    }
    return {elements:supplemental,files:files.length};
  }catch(error){
    console.info("Microsoft building supplement unavailable; retaining OSM data:",error?.message||error);
    return {elements:[],files:0};
  }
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
    if(unique.size){
      const osmElements=[...unique.values()];
      const microsoft=await loadMicrosoftBuildings(boxes,osmElements,onProgress);
      const baseElements=[...osmElements,...microsoft.elements];
      const overture=await loadOvertureBuildings(b,baseElements,onProgress);
      return {
        elements:[...baseElements,...overture],
        sources:["© OpenStreetMap contributors · Map API",...(microsoft.elements.length?["Microsoft Global ML Building Footprints"]:[]),...(overture.length?["Overture Maps buildings"]:[])],
        source:"© OpenStreetMap contributors · Map API"+(microsoft.elements.length?" + Microsoft Global ML Building Footprints":"")+(overture.length?" + Overture Maps buildings":""),
        stats:{osmElements:osmElements.length,microsoftBuildings:microsoft.elements.length,microsoftFiles:microsoft.files,overtureBuildings:overture.length}
      };
    }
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
        if(unique.size){
          const osmElements=[...unique.values()];
          const microsoft=await loadMicrosoftBuildings(boxes,osmElements,onProgress);
          const baseElements=[...osmElements,...microsoft.elements];
          const overture=await loadOvertureBuildings(b,baseElements,onProgress);
          return {
            elements:[...baseElements,...overture],
            sources:["© OpenStreetMap contributors · Overpass",...(microsoft.elements.length?["Microsoft Global ML Building Footprints"]:[]),...(overture.length?["Overture Maps buildings"]:[])],
            source:"© OpenStreetMap contributors · Overpass"+(microsoft.elements.length?" + Microsoft Global ML Building Footprints":"")+(overture.length?" + Overture Maps buildings":""),
            stats:{osmElements:osmElements.length,microsoftBuildings:microsoft.elements.length,microsoftFiles:microsoft.files,overtureBuildings:overture.length}
          };
        }
        lastError=new Error("Overpass returned an empty sector.");
        failedEndpoints++;
      }catch(error){lastError=error;failedEndpoints++;}
    }
    if(failedEndpoints===OVERPASS.length)overpassUnavailableUntil=Date.now()+120000;
  }
  // Microsoft can still provide footprints in areas where OSM and its
  // Overpass backup return no mapped elements.
  const microsoftOnly=await loadMicrosoftBuildings(boxes,[],onProgress);
  if(microsoftOnly.elements.length){
    const overture=await loadOvertureBuildings(b,microsoftOnly.elements,onProgress);
    return {
      elements:[...microsoftOnly.elements,...overture],
      sources:["Microsoft Global ML Building Footprints",...(overture.length?["Overture Maps buildings"]:[])],
      source:"Microsoft Global ML Building Footprints"+(overture.length?" + Overture Maps buildings":""),
      stats:{osmElements:0,microsoftBuildings:microsoftOnly.elements.length,microsoftFiles:microsoftOnly.files,overtureBuildings:overture.length}
    };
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
