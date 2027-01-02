import * as THREE from "three";
import {geoToWorld,worldToGeo,normaliseOrigin} from "../core/geo.js?v=2";
import {loadOSMRegion,loadWorldCover} from "../core/data-sources.js?v=13";
import {buildElevationGrid} from "./elevation.js?v=12";
import {classifyOSM} from "./osm-parser.js?v=6";
import {buildTerrain,setTerrainLandcoverMask,buildRoads,buildBuildings,buildWaterAreas,buildTrees,prepareBuildingsForRoads,sampleTerrainSurface,setTerrainSatelliteImage,refreshRoadSurfaceTextures as refreshCachedRoadTextures} from "./mesh-builders-cc0.js?v=16";
import {clipFeaturesToChunk} from "./chunk-geometry.js";
import {loadSentinelImage} from "./sentinel-imagery.js?v=1";
import {readRegionCache,writeRegionCache} from "./world-cache.js?v=2";
import {WorldScheduler} from "./world-scheduler.js";

export const EARTH_WORLD_ID="earthstream-earth-v1";
const WORLD_WIDTH=2*Math.PI*6378137;
export const WORLD_CHUNK_COLUMNS=Math.round(WORLD_WIDTH/3200);
export const WORLD_CHUNK_SIZE=WORLD_WIDTH/WORLD_CHUNK_COLUMNS;
const MOBILE_VIEW=typeof matchMedia==="function"&&matchMedia("(pointer: coarse)").matches;
const DEVICE_MEMORY_GB=typeof navigator!=="undefined"?Number(navigator.deviceMemory)||0:0;
const HARDWARE_THREADS=typeof navigator!=="undefined"?Number(navigator.hardwareConcurrency)||0:0;
const SAVE_DATA=typeof navigator!=="undefined"&&!!navigator.connection?.saveData;
const LOW_POWER_DEVICE=MOBILE_VIEW||(DEVICE_MEMORY_GB>0&&DEVICE_MEMORY_GB<=8)||(HARDWARE_THREADS>0&&HARDWARE_THREADS<=8)||SAVE_DATA;
const LOW_POWER_DESKTOP=!MOBILE_VIEW&&LOW_POWER_DEVICE;
export const WORLD_RENDER_DISTANCE=MOBILE_VIEW?2400:LOW_POWER_DESKTOP?2400:7200;
const WORLD_DETAIL_DISTANCE=MOBILE_VIEW?1350:LOW_POWER_DESKTOP?1350:4800;
export const WORLD_LOAD_DISTANCE=MOBILE_VIEW?4500:LOW_POWER_DESKTOP?3900:9000;
export const WORLD_UNLOAD_DISTANCE=WORLD_LOAD_DISTANCE+1800;
const HALF=WORLD_CHUNK_SIZE/2;
// Mobile sectors sample the GLO-30 DEM at ~44 m spacing (72 samples over 3.2 km),
// rather than discarding one in every two source cells at the old 56-sample grid.
const WORLD_SEGMENTS=LOW_POWER_DEVICE?72:88;
async function retrySource(task,attempts=3){
  let error;
  for(let i=0;i<attempts;i++){
    try{return await task();}catch(e){error=e;if(i<attempts-1)await new Promise(resolve=>setTimeout(resolve,600*(i+1)));}
  }
  throw error;
}

function flatGrid(radius=HALF,segments=WORLD_SEGMENTS){
  const width=segments+1,heights=new Float32Array(width*width);
  return {radius,segments,width,heights,base:0,min:0,max:0,source:"Flat fallback",heightAt:()=>0};
}
function disposeGroup(group){
  group.traverse(object=>{
    object.geometry?.dispose();
    const disposeMaterial=material=>{if(!material.map?.userData?.earthstreamShared)material.map?.dispose();material.userData?.earthLandcoverMask?.dispose();material.userData?.earthSatelliteImage?.dispose();if(!material.userData?.earthstreamSharedMaterial)material.dispose();};
    if(Array.isArray(object.material))object.material.forEach(disposeMaterial);
    else if(object.material)disposeMaterial(object.material);
  });
  group.clear();
}
function samePoint(a,b){return Math.hypot(a.x-b.x,a.z-b.z)<1e-5;}
function pointInPolygon(x,z,points){
  let inside=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[i],b=points[j];
    if(((a.z>z)!==(b.z>z))&&(x<(b.x-a.x)*(z-a.z)/(b.z-a.z)+a.x))inside=!inside;
  }
  return inside;
}
function addForestFallback(areas,seedOffset=0){
  const output=[];let seed=(811+Math.abs(seedOffset))>>>0;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  for(const area of areas.filter(a=>a.type==="forest"||a.type==="scrub")){
    const pts=area.points,minX=Math.min(...pts.map(p=>p.x)),maxX=Math.max(...pts.map(p=>p.x));
    const minZ=Math.min(...pts.map(p=>p.z)),maxZ=Math.max(...pts.map(p=>p.z)),scrub=area.type==="scrub";
    const count=Math.min(scrub?180:520,Math.max(5,Math.floor((maxX-minX)*(maxZ-minZ)/(scrub?340:85))));
    for(let i=0,attempts=0;i<count&&attempts<count*9;attempts++){
      const x=minX+random()*(maxX-minX),z=minZ+random()*(maxZ-minZ);
      if(pointInPolygon(x,z,pts)){output.push(scrub?{x,z,kind:"shrub",scale:.5+random()*.55}:{x,z,species:random()>.58?"conifer":"broadleaf",scale:.72+random()*.8});i++;}
    }
  }
  return output;
}
function addGrassFallback(areas,seedOffset=0){
  const output=[];let seed=(1801+Math.abs(seedOffset))>>>0;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const maxGrass=LOW_POWER_DEVICE?650:2600;
  for(const area of areas.filter(item=>item.type==="grassland")){
    const pts=area.points;if(pts.length<3)continue;
    const minX=Math.min(...pts.map(p=>p.x)),maxX=Math.max(...pts.map(p=>p.x));
    const minZ=Math.min(...pts.map(p=>p.z)),maxZ=Math.max(...pts.map(p=>p.z));
    const boxArea=(maxX-minX)*(maxZ-minZ);
    const count=Math.min(LOW_POWER_DEVICE?360:900,Math.max(12,Math.floor(boxArea/(LOW_POWER_DEVICE?145:85))));
    for(let i=0,attempts=0;i<count&&attempts<count*7&&output.length<maxGrass;attempts++){
      const x=minX+random()*(maxX-minX),z=minZ+random()*(maxZ-minZ);
      if(pointInPolygon(x,z,pts)){
        output.push({x,z,scale:.72+random()*.92});
        i++;
      }
    }
    if(output.length>=maxGrass)break;
  }
  return output;
}

// Deterministic ecosystem fallback keeps vegetation visible when regional
// land-cover tiles are unavailable or OSM has only sparse vegetation polygons.
function addProceduralVegetation(grid,features,seedOffset=0){
  let seed=(0x51f15e+Math.abs(seedOffset))>>>0;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const areas=features.areas||[];
  const water=areas.filter(a=>a.type==="water");
  const natural=areas.filter(a=>["forest","scrub","grassland"].includes(a.type));
  const inside=(x,z,list)=>list.some(a=>a.points?.length>=3&&pointInPolygon(x,z,a.points));
  const trees=[],grasses=[];
  // Landuse=residential describes a broad land parcel, not the footprints of
  // every house. Do not clear vegetation for the entire village polygon:
  // individual buildings and mapped roads are excluded later by mergeTrees().
  const patchCount=LOW_POWER_DEVICE?22:48;
  for(let patch=0;patch<patchCount;patch++){
    const cx=(random()*1.88-.94)*HALF,cz=(random()*1.88-.94)*HALF;
    if(inside(cx,cz,water))continue;
    const radius=55+random()*115,count=LOW_POWER_DEVICE?15:34;
    for(let i=0;i<count;i++){
      const angle=random()*Math.PI*2,distance=Math.sqrt(random())*radius;
      const x=cx+Math.cos(angle)*distance,z=cz+Math.sin(angle)*distance;
      if(Math.abs(x)>HALF-6||Math.abs(z)>HALF-6||inside(x,z,water))continue;
      const ground=grid.heightAt(x,z);if(!Number.isFinite(ground)||ground>4300)continue;
      const step=12,hx1=grid.heightAt(x+step,z),hx0=grid.heightAt(x-step,z),hz1=grid.heightAt(x,z+step),hz0=grid.heightAt(x,z-step);
      if([hx1,hx0,hz1,hz0].every(Number.isFinite)){
        const slope=Math.hypot((hx1-hx0)/(2*step),(hz1-hz0)/(2*step));
        if(slope>.92)continue;
      }
      const inNatural=inside(x,z,natural);
      if(!inNatural&&random()>.78)continue;
      const conifer=ground>2200?random()>.10:ground>1250?random()>.42:random()>.76;
      trees.push({x,z,species:conifer?"conifer":"broadleaf",scale:1.05+random()*.78});
    }
    const grassCount=LOW_POWER_DEVICE?14:34,grassRadius=30+random()*58;
    for(let i=0;i<grassCount;i++){
      const angle=random()*Math.PI*2,distance=Math.sqrt(random())*grassRadius;
      const x=cx+Math.cos(angle)*distance,z=cz+Math.sin(angle)*distance;
      if(Math.abs(x)>HALF-4||Math.abs(z)>HALF-4||inside(x,z,water))continue;
      const ground=grid.heightAt(x,z);if(!Number.isFinite(ground)||ground>4050)continue;
      grasses.push({x,z,scale:.85+random()*.9});
    }
  }
  return {trees,grasses};
}
function mergeTrees(primary,secondary,roads=[],buildings=[],maxTrees=LOW_POWER_DEVICE?380:950,minSpacing=5.2){
  const result=[],occupied=new Map(),roadCells=new Map(),buildingCells=new Map(),cell=minSpacing<4?6:20;
  const key=(x,z)=>Math.floor(x/cell)+","+Math.floor(z/cell);
  const add=(map,k,value)=>{let list=map.get(k);if(!list)map.set(k,list=[]);list.push(value);};
  for(const road of roads){
    const width=Math.max(2,Number(road.tags?.width)||({motorway:13,primary:8,secondary:7,residential:4.5,service:3.2,track:2.8,footway:1.3,path:1.1}[road.type]||3));
    for(let i=0;i<road.points.length-1;i++){
      const a=road.points[i],b=road.points[i+1],distance=Math.hypot(b.x-a.x,b.z-a.z),steps=Math.max(1,Math.ceil(distance/10));
      for(let j=0;j<=steps;j++){const t=j/steps;add(roadCells,key(a.x+(b.x-a.x)*t,a.z+(b.z-a.z)*t),{x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t,radius:width*.5+2.2});}
    }
  }
  for(const building of buildings){
    const pts=building.points;if(pts.length<3)continue;
    const minX=Math.min(...pts.map(p=>p.x))-2.5,maxX=Math.max(...pts.map(p=>p.x))+2.5,minZ=Math.min(...pts.map(p=>p.z))-2.5,maxZ=Math.max(...pts.map(p=>p.z))+2.5;
    const entry={pts,minX,maxX,minZ,maxZ};
    for(let x=Math.floor(minX/cell);x<=Math.floor(maxX/cell);x++)for(let z=Math.floor(minZ/cell);z<=Math.floor(maxZ/cell);z++)add(buildingCells,x+","+z,entry);
  }
  for(const point of [...primary,...secondary]){
    if(!Number.isFinite(point.x)||!Number.isFinite(point.z))continue;
    const cx=Math.floor(point.x/cell),cz=Math.floor(point.z/cell);let blocked=false;
    for(let dx=-1;dx<=1&&!blocked;dx++)for(let dz=-1;dz<=1&&!blocked;dz++){
      for(const road of roadCells.get((cx+dx)+","+(cz+dz))||[])if(Math.hypot(road.x-point.x,road.z-point.z)<road.radius){blocked=true;break;}
      if(blocked)break;
      for(const building of buildingCells.get((cx+dx)+","+(cz+dz))||[])if(point.x>=building.minX&&point.x<=building.maxX&&point.z>=building.minZ&&point.z<=building.maxZ&&pointInPolygon(point.x,point.z,building.pts)){blocked=true;break;}
    }
    if(blocked)continue;
    let duplicate=false;
    for(let dx=-1;dx<=1&&!duplicate;dx++)for(let dz=-1;dz<=1&&!duplicate;dz++)for(const nearby of occupied.get((cx+dx)+","+(cz+dz))||[])if(Math.hypot(nearby.x-point.x,nearby.z-point.z)<minSpacing){duplicate=true;break;}
    if(duplicate)continue;
    add(occupied,cx+","+cz,point);result.push(point);
    if(result.length>=maxTrees)break;
  }
  return result;
}
async function sampleCover(cover,radius,maxTrees=700,maxGrass=5200,latitude=0,grid=null){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL("./vegetation-worker.js?v=9",import.meta.url),{type:"module"});
    const timer=setTimeout(()=>{worker.terminate();reject(new Error("Vegetation worker timed out"));},15000);
    worker.onmessage=event=>{clearTimeout(timer);worker.terminate();resolve({trees:event.data.trees||[],grasses:event.data.grasses||[],surfaceMask:event.data.surfaceMask||null,surfaceMaskSize:event.data.surfaceMaskSize||256});};
    worker.onerror=error=>{clearTimeout(timer);worker.terminate();reject(error);};
    const elevationHeights=grid?.heights?.slice?.()||null;
    const transfer=[cover.pixels.buffer];
    if(elevationHeights?.buffer)transfer.push(elevationHeights.buffer);
    worker.postMessage({
      pixels:cover.pixels,width:cover.width,height:cover.height,radius,seed:7321,maxTrees,maxGrass,
      latitude,elevationHeights,elevationWidth:grid?.width||0,elevationSegments:grid?.segments||0,elevationRadius:grid?.radius||radius
    },transfer);
  });
}
function chunkId(x,y){return EARTH_WORLD_ID+":"+x+":"+y;}

export class WorldStreamer{
  constructor({scene,onStatus=()=>{},onChange=()=>{}}={}){
    this.scene=scene;this.onStatus=onStatus;this.onChange=onChange;
    this.scheduler=new WorldScheduler(LOW_POWER_DEVICE?2:3);this.chunks=new Map();this.epoch=0;this.renderQueue=[];
    this.anchor=null;this.anchorWorld=null;this.anchorChunk=null;this.worldBase=null;
    this.lastStreamPosition=null;this.lastStatsAt=0;this.collisionSyncPending=false;this.lastCollisionSyncAt=0;
    this.layers={};
    for(const name of ["terrain","roads","buildings","water","vegetation"]){
      const root=new THREE.Group();root.name="world-layer-"+name;this.layers[name]=root;scene.add(root);
    }
    this.playerGrid={radius:1e12,get base(){return this.stream.worldBase??0;},heightAt:(x,z)=>this.sampleHeight(x,z)};
    this.playerGrid.stream=this;
  }
  setAnchor(place){
    this.epoch++;this.clearChunks();
    this.anchor=normaliseOrigin(place.lat,place.lon);
    this.anchorWorld=geoToWorld(this.anchor.lon,this.anchor.lat);
    this.anchorChunk=this.indicesAtWorld(this.anchorWorld.x,this.anchorWorld.y);
    this.worldBase=null;this.lastStreamPosition={x:0,z:0};
  }
  async start(place){
    this.setAnchor(place);
    const centre=this.getChunk(this.anchorChunk.x,this.anchorChunk.y);
    await this.loadChunk(centre,180);
    if(!this.isWorldBaseReady()||!centre.data)return null;
    this.renderChunk(centre);
    // Attach the central terrain mesh before the UI reports the world online.
    // This avoids an "online" empty-sky state while the first render job waits
    // for the normal animation-loop queue.
    this.processRenderQueue();
    const terrainReady=centre.placements.terrain?.children.some(object=>
      object.isMesh&&object.name==="real-elevation-terrain"
    );
    if(!terrainReady)throw new Error("The first terrain mesh could not be created. Check the elevation data and terrain renderer.");
    this.update(0,0,true);
    this.syncPlayerWorld();
    return {chunk:centre,grid:this.playerGrid,anchor:this.anchor};
  }
  indicesAtWorld(x,y){
    const wrappedX=((x+WORLD_WIDTH/2)%WORLD_WIDTH+WORLD_WIDTH)%WORLD_WIDTH;
    return {x:Math.min(WORLD_CHUNK_COLUMNS-1,Math.floor(wrappedX/WORLD_CHUNK_SIZE)),y:Math.max(0,Math.min(WORLD_CHUNK_COLUMNS-1,Math.floor((y+WORLD_WIDTH/2)/WORLD_CHUNK_SIZE)))};
  }
  chunkForScene(x,z){
    const worldX=this.anchorWorld.x+x,worldY=this.anchorWorld.y-z;
    const index=this.indicesAtWorld(worldX,worldY);
    return {x:index.x,y:index.y,key:chunkId(index.x,index.y)};
  }
  makeChunk(ix,iy){
    const centreX=(ix+.5)*WORLD_CHUNK_SIZE-WORLD_WIDTH/2,centreY=(iy+.5)*WORLD_CHUNK_SIZE-WORLD_WIDTH/2;
    const origin=worldToGeo(centreX,centreY);
    let offsetX=centreX-this.anchorWorld.x;
    if(offsetX>WORLD_WIDTH/2)offsetX-=WORLD_WIDTH;
    else if(offsetX<-WORLD_WIDTH/2)offsetX+=WORLD_WIDTH;
    return {id:chunkId(ix,iy),ix,iy,origin,offsetX,offsetZ:this.anchorWorld.y-centreY,data:null,loading:null,rendered:false,placements:{},collisionFootprints:[],stats:null};
  }
  getChunk(ix,iy){
    const id=chunkId(ix,iy);let chunk=this.chunks.get(id);
    if(!chunk){chunk=this.makeChunk(ix,iy);this.chunks.set(id,chunk);}
    return chunk;
  }
  distanceToChunk(chunk,x,z){
    const dx=Math.max(0,Math.abs(x-chunk.offsetX)-HALF),dz=Math.max(0,Math.abs(z-chunk.offsetZ)-HALF);
    return Math.hypot(dx,dz);
  }
  async loadChunk(chunk,priority=50){
    if(chunk.data)return chunk;
    if(chunk.loading)return chunk.loading;
    const epoch=this.epoch,id=chunk.id,origin=chunk.origin,cacheKey="osm:earth-v15:"+(LOW_POWER_DEVICE?"mobile:":"desktop:")+chunk.ix+":"+chunk.iy;
    const terrainTask=this.scheduler.schedule("elevation:"+epoch+":"+id,priority+10,
      ()=>retrySource(()=>buildElevationGrid(origin,{radius:HALF,segments:WORLD_SEGMENTS}))
    );
    // Map features are deliberately independent of the terrain bootstrap.
    // Microsoft supplemental footprints are part of loadOSMRegion and may
    // take much longer than the first DEM; never make the first visible world
    // wait for roads/buildings from a remote service.
    chunk.osmRetryAt=0;
    chunk.osmLoading=this.scheduler.schedule("osm:"+epoch+":"+id,priority+7,async()=>{
      const cached=await readRegionCache(cacheKey);
      if(cached?.elements?.length)return cached;
      const fresh=await retrySource(()=>loadOSMRegion(origin,HALF),1);
      if(fresh?.elements?.length)await writeRegionCache(cacheKey,fresh);
      return fresh;
    }).then(osm=>{
      if(epoch!==this.epoch||this.chunks.get(id)!==chunk)return null;
      if(chunk.data)this.applyOSMData(chunk,osm);
      else chunk.pendingOSM=osm;
      return osm;
    }).catch(error=>{
      chunk.osmRetryAt=Date.now()+4000;
      console.warn("OSM sector load deferred/retry scheduled:",id,error);
      return null;
    }).finally(()=>{chunk.osmLoading=null;});
    // The initial load resolves as soon as elevation is ready. The player,
    // terrain mesh and camera can start while OSM/ Microsoft/WorldCover data
    // finish independently.
    chunk.loading=terrainTask.then(grid=>{
      if(epoch!==this.epoch||this.chunks.get(id)!==chunk)return null;
      const emptyFeatures=clipFeaturesToChunk(classifyOSM([],origin),HALF);
      const chunkSeed=(Math.imul(chunk.ix,73856093)^Math.imul(chunk.iy,19349663))>>>0;
      const ecology=addProceduralVegetation(grid,emptyFeatures,chunkSeed);
      chunk.fallbackTrees=[];chunk.fallbackGrass=[];
      chunk.proceduralTrees=ecology.trees;chunk.proceduralGrasses=ecology.grasses;
      chunk.vegetationLoaded=false;chunk.vegetationLoading=null;
      chunk.osmLoaded=false;
      chunk.osmRetryAt=chunk.osmRetryAt||0;
      chunk.data={
        grid,features:emptyFeatures,
        trees:ecology.trees||[],grasses:ecology.grasses||[]
      };
      if(!this.isWorldBaseReady()&&chunk.ix===this.anchorChunk.x&&chunk.iy===this.anchorChunk.y){
        const anchorLocalX=-chunk.offsetX,anchorLocalZ=-chunk.offsetZ;
        this.worldBase=grid.heightAt(anchorLocalX,anchorLocalZ);
        if(!Number.isFinite(this.worldBase))this.worldBase=grid.base||0;
      }
      // Apply OSM immediately when it completed before the DEM.
      if(chunk.pendingOSM){
        const pending=chunk.pendingOSM;chunk.pendingOSM=null;
        this.applyOSMData(chunk,pending);
      }
      this.loadSatelliteImagery(chunk,priority);
      if(this.isWorldBaseReady()){
        const distance=this.distanceToChunk(chunk,this.lastStreamPosition?.x||0,this.lastStreamPosition?.z||0);
        if(distance<=WORLD_RENDER_DISTANCE)this.renderChunk(chunk);
      }
      this.emitStatus();
      return chunk;
    }).catch(error=>{
      chunk.retryAt=Date.now()+5000;
      console.warn("Elevation sector load failed:",id,error);
      return null;
    }).finally(()=>{chunk.loading=null;});
    return chunk.loading;
  }
  applyOSMData(chunk,osm){
    if(!chunk?.data||!osm||chunk.osmLoaded)return null;
    const features=clipFeaturesToChunk(classifyOSM(osm.elements||[],chunk.origin),HALF);
    const chunkSeed=(Math.imul(chunk.ix,73856093)^Math.imul(chunk.iy,19349663))>>>0;
    const fallbackTrees=addForestFallback(features.areas,chunkSeed);
    const fallbackGrass=addGrassFallback(features.areas,chunkSeed);
    const ecology=addProceduralVegetation(chunk.data.grid,features,chunkSeed);
    const trees=mergeTrees([...fallbackTrees,...(ecology.trees||[])],features.treeNodes,features.roads,features.buildings);
    const grasses=mergeTrees([...fallbackGrass,...(ecology.grasses||[])],[],features.roads,features.buildings,LOW_POWER_DEVICE?600:1900,2.8);
    chunk.fallbackTrees=fallbackTrees;chunk.fallbackGrass=fallbackGrass;
    chunk.proceduralTrees=ecology.trees||[];chunk.proceduralGrasses=ecology.grasses||[];
    chunk.data.features=features;chunk.data.trees=trees;chunk.data.grasses=grasses;
    chunk.osmLoaded=true;chunk.osmRetryAt=0;chunk.pendingOSM=null;
    if(chunk.rendered)this.refreshChunkInfrastructure(chunk);
    else this.renderChunk(chunk);
    this.loadVegetation(chunk);
    this.emitStatus();
    return chunk;
  }
  loadOSMRetry(chunk,priority=50){
    if(!chunk.data||chunk.osmLoaded||chunk.osmLoading)return;
    if(chunk.osmRetryAt&&chunk.osmRetryAt>Date.now())return;
    const epoch=this.epoch,id=chunk.id,cacheKey="osm:earth-v15:"+(LOW_POWER_DEVICE?"mobile:":"desktop:")+chunk.ix+":"+chunk.iy;
    chunk.osmLoading=this.scheduler.schedule("osm-retry:"+epoch+":"+id,priority+7,async()=>{
      const cached=await readRegionCache(cacheKey);
      if(cached?.elements?.length)return cached;
      const fresh=await loadOSMRegion(chunk.origin,HALF);
      if(fresh?.elements?.length)await writeRegionCache(cacheKey,fresh);
      return fresh;
    }).then(osm=>{
      if(epoch!==this.epoch||this.chunks.get(id)!==chunk)return null;
      return this.applyOSMData(chunk,osm);
    }).catch(error=>{
      chunk.osmRetryAt=Date.now()+15000;
      console.warn("OSM sector retry failed:",id,error);
      return null;
    }).finally(()=>{chunk.osmLoading=null;});
    return chunk.osmLoading;
  }
  loadSatelliteImagery(chunk,priority=45){
    if(!chunk?.data||chunk.satelliteLoaded||chunk.satelliteLoading)return;
    const epoch=this.epoch,id=chunk.id;
    chunk.satelliteLoading=this.scheduler.schedule("sentinel:"+epoch+":"+id,priority+2,
      ()=>loadSentinelImage(chunk.origin,HALF,256)
    ).then(result=>{
      if(epoch!==this.epoch||this.chunks.get(id)!==chunk)return null;
      chunk.satelliteLoaded=true;
      if(!result?.data)return null;
      chunk.data.satelliteImage=result;
      const terrainRoot=chunk.placements?.terrain;
      if(terrainRoot)terrainRoot.traverse(object=>{
        if(object.isMesh&&object.name==="real-elevation-terrain"){
          setTerrainSatelliteImage(object,result.data,result.size||256);
        }
      });
      return result;
    }).catch(error=>{
      chunk.satelliteLoaded=true;
      console.info("Sentinel-2 imagery skipped for sector:",id,error?.message||error);
      return null;
    }).finally(()=>{chunk.satelliteLoading=null;});
    return chunk.satelliteLoading;
  }
  isWorldBaseReady(){return Number.isFinite(this.worldBase);}
  sampleHeight(x,z){
    if(!this.anchorWorld)return NaN;
    const worldX=this.anchorWorld.x+x,worldY=this.anchorWorld.y-z,index=this.indicesAtWorld(worldX,worldY);
    const candidates=[];
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){
      const chunkX=((index.x+dx)%WORLD_CHUNK_COLUMNS+WORLD_CHUNK_COLUMNS)%WORLD_CHUNK_COLUMNS,chunkY=index.y+dy;
      if(chunkY>=0&&chunkY<WORLD_CHUNK_COLUMNS)candidates.push({x:chunkX,y:chunkY});
    }
    for(const candidate of candidates){
      const chunk=this.chunks.get(chunkId(candidate.x,candidate.y));
      if(!chunk?.data?.grid)continue;
      const lx=x-chunk.offsetX,lz=z-chunk.offsetZ;
      if(Math.abs(lx)<=HALF+.2&&Math.abs(lz)<=HALF+.2){
        const h=sampleTerrainSurface(chunk.data.grid,lx,lz);
        if(Number.isFinite(h))return h;
      }
    }
    return NaN;
  }
  getCollisionFootprints(){
    const output=[];
    for(const chunk of this.chunks.values())if(chunk.rendered){
      for(const item of chunk.collisionFootprints){
        output.push({...item,footprint:item.footprint.map(point=>({x:point.x+chunk.offsetX,z:point.z+chunk.offsetZ})),center:{x:item.center.x+chunk.offsetX,z:item.center.z+chunk.offsetZ}});
      }
    }
    return output;
  }
  syncPlayerWorld(){this.onChange(this.playerGrid,this.getCollisionFootprints(),this.layers.terrain);}
  flushCollisionSync(force=false){
    if(!this.collisionSyncPending)return false;
    const now=typeof performance!=="undefined"?performance.now():Date.now();
    if(!force&&now-this.lastCollisionSyncAt<100)return false;
    this.collisionSyncPending=false;this.lastCollisionSyncAt=now;this.syncPlayerWorld();return true;
  }
  replaceChunkLayer(chunk,name,mesh){
    const previous=chunk.placements[name];
    if(previous){
      if(previous.parent)previous.parent.remove(previous);
      disposeGroup(previous);
      delete chunk.placements[name];
    }
    if(!mesh)return;
    const group=new THREE.Group();
    group.name=chunk.id+"-"+name;
    group.position.set(chunk.offsetX,chunk.data.grid.base-this.worldBase,chunk.offsetZ);
    group.add(mesh);
    this.layers[name].add(group);
    chunk.placements[name]=group;
  }
  queueChunkRender(chunk){
    if(!chunk.data||!this.isWorldBaseReady()||chunk.renderQueued||chunk.renderComplete)return;
    chunk.renderQueued=true;
    const token=(chunk.renderQueueToken||0)+1;chunk.renderQueueToken=token;
    const distance=this.distanceToChunk(chunk,this.lastStreamPosition?.x||0,this.lastStreamPosition?.z||0);
    this.renderQueue.push({chunk,token,priority:Math.max(0,10000-Math.floor(distance))});
    if(this.renderQueue.length>1)this.renderQueue.sort((a,b)=>b.priority-a.priority);
  }
  processRenderQueue(){
    if(!this.renderQueue.length)return false;
    const job=this.renderQueue.shift(),chunk=job.chunk;
    if(job.token!==chunk.renderQueueToken||!chunk.renderQueued)return false;
    chunk.renderQueued=false;
    if(this.chunks.get(chunk.id)!==chunk||!chunk.data)return false;
    const distance=this.distanceToChunk(chunk,this.lastStreamPosition?.x||0,this.lastStreamPosition?.z||0);
    if(distance>WORLD_RENDER_DISTANCE+450)return false;
    const {grid,features}=chunk.data,stage=chunk.renderStage??0;
    const safeBuild=(label,build)=>{
      try{return build();}
      catch(error){console.error("Earthstream "+label+" mesh build failed:",chunk.id,error);chunk.meshErrors={...(chunk.meshErrors||{}),[label]:String(error?.message||error)};return null;}
    };
    const safeReplace=(name,mesh)=>{
      try{this.replaceChunkLayer(chunk,name,mesh);}
      catch(error){console.error("Earthstream "+name+" layer attach failed:",chunk.id,error);chunk.meshErrors={...(chunk.meshErrors||{}),[name+"Attach"]:String(error?.message||error)};}
    };
    try{
      if(stage===0){
        const terrain=new THREE.Group();terrain.name=chunk.id+"-terrain";
        terrain.position.set(chunk.offsetX,grid.base-this.worldBase,chunk.offsetZ);
        const mesh=safeBuild("terrain",()=>buildTerrain(grid,this.worldBase,chunk.origin.lat));
        if(mesh){
          if(chunk.data.surfaceMask)setTerrainLandcoverMask(mesh,chunk.data.surfaceMask,chunk.data.surfaceMaskSize||256,chunk.data.surfaceMask2||null);
          if(chunk.data.satelliteImage?.data)setTerrainSatelliteImage(mesh,chunk.data.satelliteImage.data,chunk.data.satelliteImage.size||256);
          terrain.add(mesh);
        }
        this.layers.terrain.add(terrain);chunk.placements.terrain=terrain;
        chunk.rendered=true;chunk.renderStage=1;
      }else if(stage===1){
        const batchSize=LOW_POWER_DEVICE?220:560;
        if(!chunk.roadBatchHolder){
          const holder=new THREE.Group();holder.name=chunk.id+"-road-batches";
          safeReplace("roads",holder);chunk.roadBatchHolder=holder;chunk.roadBatchCursor=0;
          chunk.stats={...(chunk.stats||{}),roads:0,intersections:0,roadFeatures:features.roads.length};
        }
        const cursor=chunk.roadBatchCursor||0,batch=features.roads.slice(cursor,cursor+batchSize);
        if(batch.length){
          const isFinalBatch=cursor+batch.length>=features.roads.length;
          const road=safeBuild("roads",()=>buildRoads(batch,grid,{includeIntersections:isFinalBatch,junctionContext:features.roads}));
          if(road){
            if(road.userData?.closeDetails)road.userData.closeDetails.visible=(chunk.lodTier||0)>=2;
            chunk.roadBatchHolder.add(road);
          }
          chunk.stats.roads=(chunk.stats.roads||0)+(road?.userData.segmentCount||0);chunk.stats.intersections=(chunk.stats.intersections||0)+(road?.userData.intersectionCount||0);
        }
        chunk.roadBatchCursor=cursor+batch.length;
        if(chunk.roadBatchCursor>=features.roads.length){
          chunk.roadBatchHolder=null;chunk.roadBatchCursor=0;chunk.renderStage=2;
        }
      }else if(stage===2){
        if(chunk.simplified){
          // Buildings are expensive and unreadable at the outer terrain ring.
          // Roads and water remain visible so the world still looks connected.
          safeReplace("buildings",null);
          chunk.collisionFootprints=[];
          chunk.renderStage=3;
        }else{
        if(!chunk.buildingBatchHolder){
          chunk.buildableBuildings=prepareBuildingsForRoads(features.buildings,features.roads);
          const holder=new THREE.Group();holder.name=chunk.id+"-building-batches";
          safeReplace("buildings",holder);chunk.buildingBatchHolder=holder;chunk.buildingBatchCursor=0;
          chunk.buildingCollisionFootprints=[];
          chunk.buildingStats={buildings:0,roofs:0,roadConflictsRemoved:chunk.buildableBuildings.removed||0,access:0};
          const oldDetails=chunk.placements.buildingDetails;
          if(oldDetails){if(oldDetails.parent)oldDetails.parent.remove(oldDetails);disposeGroup(oldDetails);delete chunk.placements.buildingDetails;}
          chunk.detailCell=null;chunk.detailPending=false;chunk.detailToken=(chunk.detailToken||0)+1;
        }
        const batchSize=LOW_POWER_DEVICE?120:360;
        const cursor=chunk.buildingBatchCursor||0,source=chunk.buildableBuildings.features;
        const batch=source.slice(cursor,cursor+batchSize);
        if(batch.length||(!source.length&&cursor===0)){
          const roadClearanceResult={features:batch,removed:cursor===0?chunk.buildableBuildings.removed||0:0};
          const buildings=safeBuild("buildings",()=>buildBuildings(batch,grid,features.roads,{detailLevel:0,roadClearanceResult,origin:chunk.origin,elevation:grid.base,settlementDensity:features.buildings.length/Math.max(1,(4*HALF*HALF)/1e6)}));
          if(buildings){
            chunk.buildingBatchHolder.add(buildings);
            chunk.buildingCollisionFootprints.push(...(buildings.userData.collisionFootprints||[]));
            chunk.buildingStats.buildings+=buildings.userData.buildingCount||0;
            chunk.buildingStats.roofs+=buildings.userData.roofCount||0;
            chunk.buildingStats.roadConflictsRemoved+=cursor===0?0:(buildings.userData.roadClearanceRemoved||0);
            chunk.buildingStats.access+=buildings.userData.accessPathCount||0;
          }
        }
        chunk.buildingBatchCursor=cursor+batch.length;
        if(chunk.buildingBatchCursor>=source.length){
          chunk.collisionFootprints=chunk.buildingCollisionFootprints;
          chunk.stats={...(chunk.stats||{}),...chunk.buildingStats};
          chunk.buildingBatchHolder=null;chunk.buildableBuildings=null;chunk.buildingBatchCursor=0;
          chunk.buildingCollisionFootprints=null;chunk.buildingStats=null;
          chunk.detailLevel=0;chunk.renderStage=3;this.collisionSyncPending=true;
        }
        }
      }else if(stage===3){
        const water=safeBuild("water",()=>buildWaterAreas(features.areas,grid,features.waterways));
        safeReplace("water",water);chunk.renderStage=4;
      }else if(stage===4){
        const vegetation=chunk.simplified?null:safeBuild("vegetation",()=>buildTrees(chunk.data.trees||[],grid,chunk.data.grasses||[]));
        safeReplace("vegetation",vegetation);
        chunk.stats={...(chunk.stats||{}),trees:chunk.simplified?0:(chunk.data.trees||[]).length+(chunk.data.grasses||[]).length};
        chunk.renderStage=5;chunk.renderComplete=true;
        if(chunk.osmLoaded)this.loadVegetation(chunk);
        const focusX=this.lastStreamPosition?.x||0,focusZ=this.lastStreamPosition?.z||0;
        // Start nearby facade and building-access details as soon as the base
        // sector is ready; don't wait for the player to move another 85 metres.
        if(this.distanceToChunk(chunk,focusX,focusZ)<=220)this.queueChunkDetails(chunk);
        this.emitStatus();
      }
    }catch(error){
      console.error("Earthstream sector render stage failed:",chunk.id,stage,error);
      chunk.meshErrors={...(chunk.meshErrors||{}),["stage"+stage]:String(error?.message||error)};
      chunk.renderStage=stage+1;
      if(chunk.renderStage>4){chunk.renderComplete=true;this.emitStatus();}
    }
    if(!chunk.renderComplete)this.queueChunkRender(chunk);
    return true;
  }
  refreshChunkInfrastructure(chunk){
    if(!chunk.data)return;
    if(!chunk.rendered){this.renderChunk(chunk);return;}
    chunk.renderComplete=false;chunk.renderStage=1;
    chunk.roadBatchHolder=null;chunk.roadBatchCursor=0;
    chunk.buildingBatchHolder=null;chunk.buildingBatchCursor=0;
    chunk.buildableBuildings=null;chunk.buildingCollisionFootprints=null;chunk.buildingStats=null;
    this.queueChunkRender(chunk);
  }
  renderChunk(chunk){
    if(!chunk.data||!this.isWorldBaseReady())return;
    const distance=this.distanceToChunk(chunk,this.lastStreamPosition?.x||0,this.lastStreamPosition?.z||0);
    const wantsFullDetail=distance<=WORLD_DETAIL_DISTANCE;
    if(!chunk.rendered){
      chunk.simplified=!wantsFullDetail;
      chunk.renderStage=0;
    }else if(chunk.simplified&&wantsFullDetail){
      // Promote a terrain/road sector as the player approaches it. Terrain
      // stays in place; only its infrastructure layers are rebuilt at full LOD.
      chunk.simplified=false;
      this.refreshChunkInfrastructure(chunk);
      return;
    }
    if(chunk.renderComplete)return;
    this.queueChunkRender(chunk);
  }
  queueChunkDetails(chunk){
    if(!chunk.data||!chunk.rendered||!chunk.renderComplete||chunk.simplified||chunk.detailPending)return;
    const focusX=this.lastStreamPosition?.x||0,focusZ=this.lastStreamPosition?.z||0;
    const detailCell=Math.floor(focusX/120)+":"+Math.floor(focusZ/120);
    if(chunk.detailCell===detailCell)return;
    chunk.detailPending=true;
    const epoch=this.epoch,id=chunk.id,detailToken=(chunk.detailToken||0)+1;chunk.detailToken=detailToken;
    const build=()=>{
      if(detailToken!==chunk.detailToken)return;
      chunk.detailPending=false;
      if(epoch!==this.epoch||this.chunks.get(id)!==chunk||!chunk.rendered||!chunk.renderComplete)return;
      const currentX=this.lastStreamPosition?.x||0,currentZ=this.lastStreamPosition?.z||0;
      const currentCell=Math.floor(currentX/120)+":"+Math.floor(currentZ/120);
      if(currentCell!==detailCell){this.queueChunkDetails(chunk);return;}
      try{
        const {grid,features}=chunk.data;
        const localX=currentX-chunk.offsetX,localZ=currentZ-chunk.offsetZ;
        const radius=LOW_POWER_DEVICE?190:320,maxDetails=LOW_POWER_DEVICE?64:160;
        const candidates=[];
        for(const feature of features.buildings){
          const pts=feature.points;if(!pts?.length)continue;
          let x=0,z=0;for(const point of pts){x+=point.x;z+=point.z;}
          x/=pts.length;z/=pts.length;
          const distance=Math.hypot(x-localX,z-localZ);
          if(distance<=radius)candidates.push({feature,distance});
        }
        candidates.sort((a,b)=>a.distance-b.distance);
        const detailFeatures=candidates.slice(0,maxDetails).map(item=>item.feature);
        const nearbyRoads=features.roads.filter(road=>{
          const points=road.points||[],limit=radius+75;
          for(let i=1;i<points.length;i++){
            const a=points[i-1],b=points[i],dx=b.x-a.x,dz=b.z-a.z,lenSq=dx*dx+dz*dz;
            const t=lenSq?Math.max(0,Math.min(1,((localX-a.x)*dx+(localZ-a.z)*dz)/lenSq)):0;
            if(Math.hypot(localX-(a.x+dx*t),localZ-(a.z+dz*t))<=limit)return true;
          }
          return false;
        });
        const buildings=detailFeatures.length
          ?buildBuildings(detailFeatures,grid,nearbyRoads,{detailLevel:2,detailsOnly:true,obstacleFeatures:features.buildings,maxAccessPaths:LOW_POWER_DEVICE?28:72,origin:chunk.origin,elevation:grid.base,settlementDensity:features.buildings.length/Math.max(1,(4*HALF*HALF)/1e6)})
          :null;
        const previous=chunk.placements.buildingDetails;
        if(previous){if(previous.parent)previous.parent.remove(previous);disposeGroup(previous);delete chunk.placements.buildingDetails;}
        if(buildings){
          if(buildings.userData?.closeDetails)buildings.userData.closeDetails.visible=(chunk.lodTier||0)>=1;
          const holder=new THREE.Group();holder.name=chunk.id+"-nearby-building-details";
          holder.position.set(chunk.offsetX,grid.base-this.worldBase,chunk.offsetZ);
          holder.add(buildings);this.layers.buildings.add(holder);chunk.placements.buildingDetails=holder;
        }
        chunk.detailCell=detailCell;chunk.detailLevel=2;
      }catch(error){chunk.detailCell=detailCell;console.warn("Nearby building detail upgrade failed:",id,error);}
    };
    if(typeof requestIdleCallback==="function")requestIdleCallback(build,{timeout:1400});
    else setTimeout(build,150);
  }
  loadVegetation(chunk){
    if(!chunk.data||chunk.simplified||chunk.vegetationLoaded||chunk.vegetationLoading)return;
    const epoch=this.epoch,id=chunk.id;
    const coverTask=this.scheduler.schedule("cover:"+epoch+":"+id,42,()=>loadWorldCover(chunk.origin,HALF,320).catch(error=>({pixels:null,error})));
    chunk.vegetationLoading=coverTask.then(async cover=>{
      if(epoch!==this.epoch||this.chunks.get(id)!==chunk)return;
      let coverData={trees:[],grasses:[]};
      if(cover?.pixels){
        try{coverData=await sampleCover(cover,HALF,LOW_POWER_DEVICE?1200:720,LOW_POWER_DEVICE?1600:4400,chunk.origin.lat,chunk.data.grid);}catch(error){console.info("WorldCover vegetation fallback:",error.message);}
      }
      if(epoch!==this.epoch||this.chunks.get(id)!==chunk)return;
      const {grid,features}=chunk.data;
      const trees=mergeTrees([...coverData.trees,...(chunk.fallbackTrees||[]),...(chunk.proceduralTrees||[])],features.treeNodes,features.roads,features.buildings);
      const grasses=mergeTrees([...coverData.grasses,...(chunk.fallbackGrass||[]),...(chunk.proceduralGrasses||[])],[],features.roads,features.buildings,LOW_POWER_DEVICE?600:1900,2.8);
      chunk.data.trees=trees;chunk.data.grasses=grasses;chunk.vegetationLoaded=true;
      if(coverData.surfaceMask){
        chunk.data.surfaceMask=coverData.surfaceMask;chunk.data.surfaceMask2=coverData.surfaceMask2||null;chunk.data.surfaceMaskSize=coverData.surfaceMaskSize||256;
        const terrainGroup=chunk.placements.terrain;
        const terrainMesh=terrainGroup?.children.find(child=>child.name==="real-elevation-terrain");
        if(terrainMesh)setTerrainLandcoverMask(terrainMesh,coverData.surfaceMask,chunk.data.surfaceMaskSize,coverData.surfaceMask2||null);
      }
      if(chunk.rendered&&!chunk.simplified){
        // Vegetation arrives asynchronously; queue its GPU mesh replacement
        // as its own render stage instead of blocking the worker callback.
        if(chunk.renderComplete){chunk.renderComplete=false;chunk.renderStage=4;}
        this.queueChunkRender(chunk);
      }
      if(chunk.stats)chunk.stats.trees=chunk.simplified?0:trees.length+grasses.length;
      this.emitStatus();
    }).catch(error=>{console.warn("WorldCover sector unavailable:",id,error);chunk.vegetationLoaded=true;}).finally(()=>{chunk.vegetationLoading=null;});
  }
  unrenderChunk(chunk){
    if(chunk.renderQueued){chunk.renderQueued=false;chunk.renderQueueToken=(chunk.renderQueueToken||0)+1;}
    if(!chunk.rendered){chunk.renderStage=0;chunk.renderComplete=false;return;}
    for(const group of Object.values(chunk.placements)){if(group.parent)group.parent.remove(group);disposeGroup(group);}
    chunk.placements={};chunk.collisionFootprints=[];chunk.rendered=false;chunk.renderStage=0;chunk.renderComplete=false;chunk.roadBatchHolder=null;chunk.roadBatchCursor=0;chunk.buildingBatchHolder=null;chunk.buildingBatchCursor=0;chunk.buildableBuildings=null;chunk.buildingCollisionFootprints=null;chunk.buildingStats=null;chunk.detailCell=null;chunk.detailPending=false;chunk.detailToken=(chunk.detailToken||0)+1;
    this.collisionSyncPending=true;
  }
  refreshVisibleTerrainMaterials(){
    const focus=this.lastStreamPosition||{x:0,z:0};
    let refreshed=0;
    for(const chunk of this.chunks.values()){
      if(!chunk.data)continue;
      const distance=this.distanceToChunk(chunk,focus.x,focus.z);
      if(distance>WORLD_RENDER_DISTANCE+450)continue;
      const terrainRoot=chunk.placements.terrain;
      if(!terrainRoot)continue;
      const previous=terrainRoot.children.find(child=>child.name==="real-elevation-terrain");
      if(!previous)continue;
      const next=buildTerrain(chunk.data.grid,this.worldBase,chunk.origin.lat);
      if(chunk.data.surfaceMask){
        setTerrainLandcoverMask(next,chunk.data.surfaceMask,chunk.data.surfaceMaskSize||256,chunk.data.surfaceMask2||null);
      }
      if(chunk.data.satelliteImage?.data){
        setTerrainSatelliteImage(next,chunk.data.satelliteImage.data,chunk.data.satelliteImage.size||256);
      }
      terrainRoot.remove(previous);
      const previousHolder=new THREE.Group();
      previousHolder.add(previous);
      disposeGroup(previousHolder);
      terrainRoot.add(next);
      refreshed++;
    }
    return refreshed;
  }
  refreshRoadSurfaceTextures(){
    const updated=refreshCachedRoadTextures();
    if(updated)console.info("EarthStream refreshed cached Poly Haven road textures:",updated);
    return updated;
  }
  refreshVisibleInfrastructureMaterials(){
    this.refreshRoadSurfaceTextures();
    const focus=this.lastStreamPosition||{x:0,z:0};
    let refreshed=0;
    for(const chunk of this.chunks.values()){
      if(!chunk.data||!chunk.rendered)continue;
      if(this.distanceToChunk(chunk,focus.x,focus.z)>WORLD_RENDER_DISTANCE+450)continue;
      // Rebuild only the visible sector layers after their asynchronous PBR
      // maps arrive; the terrain mesh and elevation grid remain untouched.
      this.refreshChunkInfrastructure(chunk);
      refreshed++;
    }
    return refreshed;
  }
  clearChunks(){
    this.renderQueue.length=0;
    for(const chunk of this.chunks.values())this.unrenderChunk(chunk);
    this.chunks.clear();
    for(const root of Object.values(this.layers))root.clear();
    this.collisionSyncPending=false;this.syncPlayerWorld();
  }
  update(x,z,force=false){
    if(!this.anchorWorld)return null;
    const previous=this.lastStreamPosition;
    if(!force&&previous&&Math.hypot(x-previous.x,z-previous.z)<85&&!([...this.chunks.values()].some(c=>(c.retryAt&&c.retryAt<=Date.now()&&!c.loading)||(c.osmRetryAt&&c.osmRetryAt<=Date.now()&&!c.osmLoading))))return null;
    let shift=null;
    if(Math.max(Math.abs(x),Math.abs(z))>8200){
      const shiftX=Math.round(x/WORLD_CHUNK_SIZE)*WORLD_CHUNK_SIZE;
      const shiftZ=Math.round(z/WORLD_CHUNK_SIZE)*WORLD_CHUNK_SIZE;
      if(shiftX||shiftZ){
        this.anchorWorld.x+=shiftX;this.anchorWorld.y-=shiftZ;
        for(const chunk of this.chunks.values()){
          chunk.offsetX-=shiftX;chunk.offsetZ-=shiftZ;
          for(const group of Object.values(chunk.placements)){group.position.x-=shiftX;group.position.z-=shiftZ;}
        }
        x-=shiftX;z-=shiftZ;
        shift={x:shiftX,z:shiftZ};
      }
    }
    this.lastStreamPosition={x,z};
    const index=this.chunkForScene(x,z),candidates=[];
    const reach=Math.ceil((WORLD_LOAD_DISTANCE+HALF)/WORLD_CHUNK_SIZE);
    for(let dx=-reach;dx<=reach;dx++)for(let dy=-reach;dy<=reach;dy++){
      const ix=((index.x+dx)%WORLD_CHUNK_COLUMNS+WORLD_CHUNK_COLUMNS)%WORLD_CHUNK_COLUMNS,iy=index.y+dy;
      if(iy<0||iy>=WORLD_CHUNK_COLUMNS)continue;
      const chunk=this.getChunk(ix,iy),distance=this.distanceToChunk(chunk,x,z);
      candidates.push({chunk,distance});
    }
    candidates.sort((a,b)=>a.distance-b.distance);
    for(const {chunk,distance} of candidates){
      if(distance<=WORLD_LOAD_DISTANCE){
        const priority=110-Math.floor(distance/100);
        if(!chunk.data&&(!chunk.retryAt||chunk.retryAt<=Date.now())){chunk.retryAt=0;this.loadChunk(chunk,priority).catch(error=>{chunk.retryAt=Date.now()+5000;console.warn("Chunk load failed:",chunk.id,error);});}
        else if(chunk.data&&!chunk.osmLoaded&&(!chunk.osmRetryAt||chunk.osmRetryAt<=Date.now()))this.loadOSMRetry(chunk,priority);
        if(distance<=WORLD_RENDER_DISTANCE&&chunk.data)this.renderChunk(chunk);
      }
      // Rendering culling is independent from data-prefetch and cache retention.
      if(chunk.rendered&&chunk.renderComplete&&distance<=WORLD_RENDER_DISTANCE)this.queueChunkDetails(chunk);
      if(chunk.rendered&&distance>WORLD_RENDER_DISTANCE+450)this.unrenderChunk(chunk);
      if(distance>WORLD_UNLOAD_DISTANCE&&!chunk.loading){
        this.unrenderChunk(chunk);
        this.chunks.delete(chunk.id);
      }
    }
    // Prune any old chunks left outside the local candidate window.
    for(const [id,chunk] of this.chunks){
      const distance=this.distanceToChunk(chunk,x,z);
      if(distance>WORLD_UNLOAD_DISTANCE&&!chunk.loading){this.unrenderChunk(chunk);this.chunks.delete(id);}
    }
    this.emitStatus();
    return shift;
  }
  emitStatus(){
    const all=[...this.chunks.values()],rendered=all.filter(chunk=>chunk.rendered);
    const stats=rendered.reduce((sum,chunk)=>{
      sum.chunks++;sum.buildings+=chunk.stats?.buildings||0;sum.roads+=chunk.stats?.roads||0;sum.intersections=(sum.intersections||0)+(chunk.stats?.intersections||0);sum.trees+=chunk.stats?.trees||0;sum.roadConflictsRemoved=(sum.roadConflictsRemoved||0)+(chunk.stats?.roadConflictsRemoved||0);
      if(chunk.data?.grid){sum.minElevation=Math.min(sum.minElevation,chunk.data.grid.min);sum.maxElevation=Math.max(sum.maxElevation,chunk.data.grid.max);}
      return sum;
    },{chunks:0,buildings:0,roads:0,intersections:0,trees:0,roadConflictsRemoved:0,minElevation:Infinity,maxElevation:-Infinity});
    this.onStatus({loaded:all.filter(chunk=>chunk.data).length,rendered:stats.chunks,buildings:stats.buildings,roads:stats.roads,intersections:stats.intersections,trees:stats.trees,roadConflictsRemoved:stats.roadConflictsRemoved,minElevation:stats.minElevation,maxElevation:stats.maxElevation,renderDistance:WORLD_RENDER_DISTANCE,worldId:EARTH_WORLD_ID});
  }
  worldAddress(x,z){
    const rawWorldX=this.anchorWorld.x+x,worldX=((rawWorldX+WORLD_WIDTH/2)%WORLD_WIDTH+WORLD_WIDTH)%WORLD_WIDTH-WORLD_WIDTH/2,worldY=this.anchorWorld.y-z,geo=worldToGeo(worldX,worldY),index=this.indicesAtWorld(worldX,worldY);
    return {worldId:EARTH_WORLD_ID,worldX,worldY,longitude:geo.lon,latitude:geo.lat,chunkX:index.x,chunkY:index.y,chunkId:chunkId(index.x,index.y)};
  }
  setLayerVisible(name,visible){if(this.layers[name])this.layers[name].visible=!!visible;}
  getAnchor(){return this.anchor?{...this.anchor}:null;}
  getWorldGrid(){return this.playerGrid;}
  getTerrainRoot(){return this.layers.terrain;}
  dispose(){this.epoch++;this.clearChunks();for(const root of Object.values(this.layers)){if(root.parent)root.parent.remove(root);}}
}
