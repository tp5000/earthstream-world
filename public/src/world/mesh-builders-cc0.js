import * as THREE from "three";
import {getSurfaceTexture,applyTerrainSurfaces,applyWorldSurface,getBuildingMaterial,setTerrainLandcoverMask as setSurfaceLandcoverMask} from "./surface-materials-natural.js?v=7";
import {roadLaneCount,roadReferenceTexture} from "./road-reference-textures.js?v=5";
const COARSE_POINTER=typeof matchMedia==="function"&&matchMedia("(pointer: coarse)").matches;
const TERRAIN_LOW_POWER=COARSE_POINTER||(typeof navigator!=="undefined"&&(
  ((Number(navigator.deviceMemory)||0)>0&&(Number(navigator.deviceMemory)||0)<=8)||
  ((Number(navigator.hardwareConcurrency)||0)>0&&(Number(navigator.hardwareConcurrency)||0)<=8)||
  !!navigator.connection?.saveData
));
const TERRAIN_SUBDIVISIONS=TERRAIN_LOW_POWER?2:3;
const ROAD_SAMPLE_STEP=COARSE_POINTER?6:4;
const roadWidths={motorway:13,trunk:10,primary:8,secondary:7,tertiary:5.5,residential:4.5,unclassified:4,service:3.2,living_street:3.5,track:2.8,footway:1.3,path:1.1,cycleway:1.6,steps:1.2,pedestrian:3.5};
const roadDetailCache=new Map();
function roadDetailTexture(source,key){
  if(!source?.image)return null;
  if(roadDetailCache.has(key))return roadDetailCache.get(key);
  const canvas=document.createElement("canvas");canvas.width=256;canvas.height=512;
  const context=canvas.getContext("2d",{alpha:false});
  if(!context)return null;
  context.drawImage(source.image,0,0,canvas.width,canvas.height);
  const texture=new THREE.CanvasTexture(canvas);
  texture.colorSpace=THREE.NoColorSpace;
  texture.wrapS=THREE.RepeatWrapping;texture.wrapT=THREE.RepeatWrapping;
  texture.magFilter=THREE.LinearFilter;texture.minFilter=THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps=true;texture.anisotropy=source.anisotropy||2;
  texture.userData.earthstreamShared=true;texture.needsUpdate=true;
  roadDetailCache.set(key,texture);return texture;
}
function colourArray(hex){const c=new THREE.Color(hex);return [c.r,c.g,c.b];}
function pushColour(out,c){out.push(c[0],c[1],c[2]);}
function meshFrom(positions,indices,colours,material,uvScale=0,customUvs=null){
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute("position",new THREE.Float32BufferAttribute(positions,3));
  if(colours.length)geometry.setAttribute("color",new THREE.Float32BufferAttribute(colours,3));
  if(customUvs?.length===positions.length/3*2){
    geometry.setAttribute("uv",new THREE.Float32BufferAttribute(customUvs,2));
  }else if(uvScale>0){
    const uv=[];
    for(let i=0;i<positions.length;i+=3)uv.push(positions[i]*uvScale,positions[i+2]*uvScale);
    geometry.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  }
  geometry.setIndex(indices);geometry.computeVertexNormals();geometry.computeBoundingSphere();
  const mesh=new THREE.Mesh(geometry,material);mesh.frustumCulled=true;return mesh;
}

// Cache the exact, upsampled vertex heights used by the visible terrain mesh.
// Roads, paths, foundations, water and player grounding all sample its triangles,
// not the coarser bilinear DEM (which can put them inside a rendered hillside).
const terrainMeshCache=new WeakMap();
function getTerrainMeshData(grid){
  let data=terrainMeshCache.get(grid);
  if(data)return data;
  // Cubic, locally range-limited interpolation keeps hillside normals flowing
  // smoothly across DEM cells. Low-power devices use fewer mesh vertices;
  // higher-power GPUs retain the denser 3x terrain surface.
  const segments=Math.max(2,(grid.segments||grid.width-1)*TERRAIN_SUBDIVISIONS),width=segments+1;
  const step=(grid.radius*2)/segments,heights=new Float32Array(width*width);
  const sourceSegments=grid.segments||grid.width-1,sourceWidth=grid.width||sourceSegments+1;
  const source=grid.heights;
  const cubic=(p0,p1,p2,p3,t)=>{
    const t2=t*t,t3=t2*t;
    return .5*((2*p1)+(-p0+p2)*t+(2*p0-5*p1+4*p2-p3)*t2+(-p0+3*p1-3*p2+p3)*t3);
  };
  const smoothHeight=(x,z)=>{
    if(!source||source.length!==sourceWidth*sourceWidth)return grid.heightAt(x,z);
    const gx=Math.max(0,Math.min(sourceSegments,(x+grid.radius)/(grid.radius*2)*sourceSegments));
    const gz=Math.max(0,Math.min(sourceSegments,(grid.radius-z)/(grid.radius*2)*sourceSegments));
    const x0=Math.floor(gx),z0=Math.floor(gz),fx=gx-x0,fz=gz-z0,rows=[],range=[];
    for(let dy=-1;dy<=2;dy++){
      const row=Math.max(0,Math.min(sourceSegments,z0+dy)),samples=[];
      for(let dx=-1;dx<=2;dx++){
        const col=Math.max(0,Math.min(sourceSegments,x0+dx)),value=source[row*sourceWidth+col];
        samples.push(value);range.push(value);
      }
      rows.push(cubic(samples[0],samples[1],samples[2],samples[3],fx));
    }
    const value=cubic(rows[0],rows[1],rows[2],rows[3],fz);
    return Math.max(Math.min(...range),Math.min(Math.max(...range),value));
  };
  for(let row=0;row<width;row++){
    const z=grid.radius-row*step;
    for(let col=0;col<width;col++){
      const x=-grid.radius+col*step;
      heights[row*width+col]=smoothHeight(x,z);
    }
  }
  data={segments,width,step,heights};
  terrainMeshCache.set(grid,data);
  return data;
}
export function sampleTerrainSurface(grid,x,z){
  if(!grid||!Number.isFinite(x)||!Number.isFinite(z))return NaN;
  const {segments,width,step,heights}=getTerrainMeshData(grid);
  const gx=clampRoad((x+grid.radius)/step,0,segments);
  const gz=clampRoad((grid.radius-z)/step,0,segments);
  const x0=Math.min(segments-1,Math.floor(gx)),z0=Math.min(segments-1,Math.floor(gz));
  const fx=gx-x0,fz=gz-z0;
  const a=heights[z0*width+x0],b=heights[z0*width+x0+1];
  const c=heights[(z0+1)*width+x0],d=heights[(z0+1)*width+x0+1];
  // buildTerrain indexes each quad as (a,b,c) then (b,d,c), splitting on b-c.
  return fx+fz<=1
    ?a*(1-fx-fz)+b*fx+c*fz
    :b*(1-fz)+d*(fx+fz-1)+c*(1-fx);
}
export function buildTerrain(grid,worldBase=0,latitude=0){
  // Keep the mobile-friendly DEM density, but cache its exact render vertices
  // so every feature can drape onto the same triangulated surface.
  const {segments,width:n,step,heights}=getTerrainMeshData(grid),r=grid.radius;
  const positions=[],colours=[],indices=[];
  for(let row=0;row<n;row++)for(let col=0;col<n;col++){
    const x=-r+col*step,z=r-row*step,h=heights[row*n+col];
    positions.push(x,h-grid.base,z);
    // Biome and snow selection are handled by the material mask and elevation,
    // so keep vertex albedo neutral instead of tinting every high slope white.
    pushColour(colours,[1,1,1]);
  }
  for(let row=0;row<n-1;row++)for(let col=0;col<n-1;col++){
    const a=row*n+col,b=a+1,c=a+n,d=c+1;indices.push(a,b,c,b,d,c);
  }
  const material=new THREE.MeshStandardMaterial({vertexColors:true,roughness:1,metalness:0});
  applyTerrainSurfaces(material,{repeat:.22,strength:1,maskRadius:r,worldBase,latitude});
  const mesh=meshFrom(positions,indices,colours,material);mesh.receiveShadow=true;mesh.name="real-elevation-terrain";return mesh;
}
export function setTerrainLandcoverMask(mesh,data,size=256,data2=null){
  if(mesh?.material&&data?.length===size*size*4)setSurfaceLandcoverMask(mesh.material,data,size,data2);
}
// Subdivide sparse OSM segments so the ribbon follows terrain between mapped nodes.
export function sampleRoadPath(path,grid,maxStep=8){
  if(path.length<2)return path.slice();
  const output=[];
  for(let i=0;i<path.length-1;i++){
    const a=path[i],b=path[i+1],distance=Math.hypot(b.x-a.x,b.z-a.z);
    if(!Number.isFinite(distance)||distance<.01)continue;
    const mid={x:(a.x+b.x)*.5,z:(a.z+b.z)*.5};
    const h0=sampleTerrainSurface(grid,a.x,a.z),hm=sampleTerrainSurface(grid,mid.x,mid.z),h1=sampleTerrainSurface(grid,b.x,b.z);
    const halfDistance=Math.max(.05,distance*.5);
    const grade=Math.max(Math.abs(hm-h0),Math.abs(h1-hm))/halfDistance;
    const curvature=Math.abs(hm-(h0+h1)*.5);
    // Add vertices only where the DEM surface bends or climbs sharply.
    const step=grade>.22||curvature>.22?Math.min(maxStep,1.8):
      grade>.10||curvature>.08?Math.min(maxStep,3):maxStep;
    const steps=Math.max(1,Math.ceil(distance/Math.max(1.2,step)));
    for(let j=0;j<steps;j++){
      const t=j/steps,x=a.x+(b.x-a.x)*t,z=a.z+(b.z-a.z)*t;
      if(Number.isFinite(sampleTerrainSurface(grid,x,z)))output.push({x,z});
    }
  }
  const last=path[path.length-1];
  if(Number.isFinite(sampleTerrainSurface(grid,last.x,last.z)))output.push(last);
  return output;
}
function clampRoad(value,min,max){return Math.max(min,Math.min(max,value));}
// Apply small quadratic fillets at ordinary bends. Shared OSM junction
// nodes stay fixed so connected road ways still meet at the exact same point.
function roundRoadCorners(points,width,junctionPoints=[]){
  if(points.length<3)return points.slice();
  const result=[points[0]];
  const junctionClearance=Math.max(1.4,width*.58);
  for(let i=1;i<points.length-1;i++){
    const a=points[i-1],p=points[i],b=points[i+1];
    if(junctionPoints.some(node=>Math.hypot(node.x-p.x,node.z-p.z)<junctionClearance)){
      result.push(p);continue;
    }
    const ax=p.x-a.x,az=p.z-a.z,bx=b.x-p.x,bz=b.z-p.z;
    const inLength=Math.hypot(ax,az),outLength=Math.hypot(bx,bz);
    if(inLength<.2||outLength<.2){result.push(p);continue;}
    const ux=ax/inLength,uz=az/inLength,vx=bx/outLength,vz=bz/outLength;
    const dot=clampRoad(ux*vx+uz*vz,-1,1),angle=Math.acos(dot);
    if(angle<.24||angle>2.45){result.push(p);continue;}
    const trim=Math.min(7,Math.max(1.2,width*.92),inLength*.32,outLength*.32);
    if(trim<.55){result.push(p);continue;}
    const start={x:p.x-ux*trim,z:p.z-uz*trim};
    const end={x:p.x+vx*trim,z:p.z+vz*trim};
    const last=result[result.length-1];
    if(Math.hypot(start.x-last.x,start.z-last.z)>.04)result.push(start);
    for(let step=1;step<=4;step++){
      const t=step/4,u=1-t;
      result.push({
        x:u*u*start.x+2*u*t*p.x+t*t*end.x,
        z:u*u*start.z+2*u*t*p.z+t*t*end.z
      });
    }
  }
  result.push(points[points.length-1]);
  return result;
}
function junctionRadialOutline(junction){
  const arms=junction.arms||[];
  // Three approaches form a T/Y; four form a cross/plus. Keep roundabouts
  // and complex multi-arm nodes to their dedicated OSM geometry.
  if(arms.length<3||arms.length>4)return [];
  const maxHalf=Math.max(...arms.map(arm=>arm.halfWidth||0));
  if(!Number.isFinite(maxHalf)||maxHalf<.35)return [];
  const maxRadius=clampRoad(maxHalf*2.65,3.5,24),samples=128,outline=[];
  for(let i=0;i<samples;i++){
    const angle=i/samples*Math.PI*2,cosA=Math.cos(angle),sinA=Math.sin(angle);
    let radius=0;
    for(const arm of arms){
      const forward=cosA*arm.x+sinA*arm.z;
      if(forward<-.0001)continue;
      const lateral=Math.abs(-sinA*arm.x+cosA*arm.z);
      const reach=clampRoad(Math.max(arm.halfWidth*2.5,maxHalf*2.15),3.2,maxRadius);
      const alongLimit=forward>.0001?reach/forward:Infinity;
      const sideLimit=lateral>.0001?arm.halfWidth/lateral:Infinity;
      radius=Math.max(radius,Math.min(alongLimit,sideLimit));
    }
    outline.push({
      x:junction.x+Math.cos(angle)*clampRoad(radius,.28,maxRadius),
      z:junction.z+Math.sin(angle)*clampRoad(radius,.28,maxRadius)
    });
  }
  return outline;
}
function roadGradeLimit(type){
  return ({motorway:.075,trunk:.09,primary:.11,secondary:.13,tertiary:.15,residential:.17,unclassified:.17,service:.18,track:.23,footway:.25,path:.25,steps:.32,cycleway:.12})[type]||.16;
}
function roadSurfaceClass(tags={},type=""){
  const kind=String(type||tags.highway||"").toLowerCase();
  const surface=String(tags.surface||tags["surface:ground"]||"").toLowerCase().split(":")[0].trim();
  const tracktype=String(tags.tracktype||"").toLowerCase();
  const sacScale=String(tags.sac_scale||"").toLowerCase();
  if(["snow","ice","glacier"].includes(surface))return "snow";
  if(["asphalt","chipseal","tarmac","bitumen"].includes(surface))return "asphalt";
  if(["concrete","concrete_lanes","concrete_plates"].includes(surface))return "concrete";
  if(["wood","wood_planks","boardwalk"].includes(surface))return "wood";
  if(["paving_stones","sett","cobblestone","bricks","metal"].includes(surface))return "paving";
  if(["sand","fine_sand"].includes(surface))return "sand";
  if(["rock","rocky","stone","scree","pebblestone"].includes(surface))return "stone";
  if(["gravel","fine_gravel","compacted","pebblestone","gravel_turf"].includes(surface))return "gravel";
  if(["dirt","earth","ground","grass","mud","clay","woodchips","salt"].includes(surface))return surface==="mud"?"mud":"dirt";
  if(surface==="paved")return ["footway","path","bridleway","steps","pedestrian"].includes(kind)?"concrete":"asphalt";
  if(surface==="unpaved")return tracktype==="grade4"||tracktype==="grade5"?"dirt":"gravel";
  if(tracktype==="grade1"||tracktype==="grade2")return "gravel";
  if(tracktype==="grade3")return "dirt";
  if(tracktype==="grade4"||tracktype==="grade5")return "mud";
  if(kind==="steps")return "stone";
  if(["mountain_hiking","demanding_mountain_hiking","alpine_hiking","demanding_alpine_hiking"].includes(sacScale))return "stone";
  if(kind==="track")return "gravel";
  if(kind==="footway"&&String(tags.footway||"").toLowerCase()==="sidewalk")return "concrete";
  if(["footway","path","bridleway"].includes(kind))return "gravel";
  if(kind==="pedestrian")return "concrete";
  return "asphalt";
}
const ROAD_SURFACE_MAP={
  asphalt:null,concrete:"roadConcrete",paving:"roadPaving",wood:"roadWood",
  gravel:"roadGravel",dirt:"roadDirt",sand:"roadSand",
  stone:"roadStone",mud:"roadMud",snow:"roadSnow"
};
const ROAD_SURFACE_SCALE={
  asphalt:1,concrete:.25,paving:.3,wood:.34,gravel:.34,dirt:.30,sand:.24,stone:.28,mud:.30,snow:.24
};
function roadWidthMeters(tags={},type=""){
  const raw=parseFloat(String(tags.width||tags.est_width||tags["est_width:carriageway"]||"").replace(/[^0-9.]/g,""));
  if(Number.isFinite(raw)&&raw>.55&&raw<40)return raw;
  const kind=String(type||tags.highway||"").toLowerCase();
  const base=roadWidths[kind]||3;
  if(["footway","path","bridleway","steps","cycleway","pedestrian"].includes(kind))return base;
  const lanes=roadLaneCount(tags,kind,base);
  const laneWidth=["motorway","trunk"].includes(kind)?3.5:2.95;
  return Math.max(base,lanes*laneWidth+(lanes>1?0.6:0));
}
function constrainedRoadProfile(path,grid,type){
  const heights=path.map(p=>sampleTerrainSurface(grid,p.x,p.z)-grid.base);
  const limit=roadGradeLimit(type);
  // Two directional passes constrain grade without flattening the whole route.
  for(let pass=0;pass<2;pass++){
    for(let i=1;i<path.length;i++){
      const d=Math.max(.1,Math.hypot(path[i].x-path[i-1].x,path[i].z-path[i-1].z));
      heights[i]=clampRoad(heights[i],heights[i-1]-limit*d,heights[i-1]+limit*d);
    }
    for(let i=path.length-2;i>=0;i--){
      const d=Math.max(.1,Math.hypot(path[i+1].x-path[i].x,path[i+1].z-path[i].z));
      heights[i]=clampRoad(heights[i],heights[i+1]-limit*d,heights[i+1]+limit*d);
    }
  }
  // Keep the constrained road close to terrain rather than accumulating drift
  // across a long mountainous segment.
  const raw=path.map(p=>sampleTerrainSurface(grid,p.x,p.z)-grid.base);
  return heights.map((h,i)=>clampRoad(h,raw[i]-.65,raw[i]+.65));
}
function addRoadMesh(group,positions,indices,colours,name,materialOptions,surface=null,customUvs=null,textureOverride=null){
  if(!indices.length)return null;
  const baseTexture=textureOverride||(surface?getSurfaceTexture(surface.name):null);
  const map=surface?null:(baseTexture?.userData?.earthstreamShared?baseTexture:(baseTexture?.clone()||null));
  if(map){map.wrapS=THREE.RepeatWrapping;map.wrapT=THREE.RepeatWrapping;map.repeat.set(1,1);map.needsUpdate=true;}
  const surfaceBatch=name.startsWith("road-surfaces-")?name.slice("road-surfaces-".length):"";
  const isAsphalt=name==="road-intersection-hubs"||surfaceBatch.startsWith("asphalt");
  const roadNormal=isAsphalt?roadDetailTexture(getSurfaceTexture("asphaltNormal"),"asphalt-normal"):null;
  const roadRoughness=isAsphalt?roadDetailTexture(getSurfaceTexture("asphaltRoughness"),"asphalt-roughness"):null;
  const material=new THREE.MeshStandardMaterial({
    vertexColors:true,roughness:.95,side:THREE.DoubleSide,map,
    ...(isAsphalt?{normalMap:roadNormal,roughnessMap:roadRoughness,normalScale:new THREE.Vector2(.24,.24)}:{}),
    ...materialOptions
  });
  if(surface)applyWorldSurface(material,surface.name,{repeat:surface.repeat??.125,strength:surface.strength??.56,projection:surface.projection??"triplanar"});
  const mesh=meshFrom(positions,indices,colours,material,surface?.repeat??0,customUvs);mesh.name=name;group.add(mesh);return mesh;
}
export function buildRoads(features,grid,options={}){
  // Road vertices follow the exact triangles visible beneath them, including
  // uphill/downhill transitions and cross-slope changes.
  const surfaceHeight=(x,z)=>sampleTerrainSurface(grid,x,z);
  const group=new THREE.Group();group.name="road-infrastructure";
  const roadBatches=new Map();
  const getRoadBatch=(surfaceClass,lanes)=>{
    const laneClass=lanes>=3?"double":lanes>=2?"single":"local";
    const key=surfaceClass==="asphalt"?"asphalt-"+laneClass:surfaceClass;
    let batch=roadBatches.get(key);
    if(!batch){
      batch={
        key,surfaceClass,
        lanes:surfaceClass==="asphalt"?lanes:1,
        marked:surfaceClass==="asphalt"&&lanes>=2,
        tileLength:laneClass==="double"?34:laneClass==="single"?26:18,
        positions:[],indices:[],colours:[],uvs:[],vertices:0,segments:0
      };
      roadBatches.set(key,batch);
    }
    return batch;
  };
  const shoulderPos=[],shoulderIdx=[],shoulderCol=[],wallPos=[],wallIdx=[],wallCol=[],railPos=[],railIdx=[],railCol=[];
  let shoulderVertices=0,wallVertices=0,railVertices=0,segments=0,bridgeCount=0,wallSegments=0;
  const stone=colourArray(0xaaa69b),shoulder=colourArray(0xb9aa8e),rail=colourArray(0x858981);
  const dummy=new THREE.Object3D();
  const bridgeRecords=[],junctionSections=new Map();
  if(options.includeIntersections){
    const context=options.junctionContext||features;
    for(let roadIndex=0;roadIndex<context.length;roadIndex++){
      const road=context[roadIndex],tags=road.tags||{},points=road.points||[];
      const layer=Number(tags.layer)||0,isBridge=(tags.bridge&&tags.bridge!=="no")||layer>0;
      const isTunnel=(tags.tunnel&&tags.tunnel!=="no")||layer<0;
      if(isBridge||isTunnel||points.length<2)continue;
      const width=roadWidthMeters(tags,road.type);
      const half=clampRoad(width*.5,.45,14),roadKey=road.id??("way-"+roadIndex);
      const surfaceClass=roadSurfaceClass(tags,road.type);
      for(const node of road.junctionPoints||[]){
        let nearestIndex=-1,nearestDistance=Infinity;
        for(let i=0;i<points.length;i++){
          const distance=Math.hypot(points[i].x-node.x,points[i].z-node.z);
          if(distance<nearestDistance){nearestDistance=distance;nearestIndex=i;}
        }
        if(nearestIndex<0||nearestDistance>.22)continue;
        const key=Math.round(node.x*20)+":"+Math.round(node.z*20);
        let junction=junctionSections.get(key);
        if(!junction)junctionSections.set(key,junction={x:node.x,z:node.z,arms:[],roads:new Set(),surfaceClasses:new Map()});
        junction.roads.add(roadKey);
        junction.surfaceClasses.set(surfaceClass,(junction.surfaceClasses.get(surfaceClass)||0)+Math.max(1,width));
        const addArm=other=>{
          const dx=other.x-node.x,dz=other.z-node.z,length=Math.hypot(dx,dz);
          if(length<.1)return;
          const armX=dx/length,armZ=dz/length;
          const existing=junction.arms.find(arm=>arm.x*armX+arm.z*armZ>.985);
          if(existing){
            if(half>existing.halfWidth)existing.halfWidth=half;
            return;
          }
          junction.arms.push({x:armX,z:armZ,halfWidth:half,surfaceClass,roadKey});
        };
        if(nearestIndex>0)addArm(points[nearestIndex-1]);
        if(nearestIndex<points.length-1)addArm(points[nearestIndex+1]);
      }
    }
  }
  for(const road of features){
    const tags=road.tags||{},layer=Number(tags.layer)||0;
    const isTunnel=(tags.tunnel&&tags.tunnel!=="no")||layer<0;
    if(isTunnel)continue; // Terrain openings are not generated yet.
    const isBridge=(tags.bridge&&tags.bridge!=="no")||layer>0;
    const width=roadWidthMeters(tags,road.type);
    const surfaceClass=roadSurfaceClass(tags,road.type);
    const curvedPoints=roundRoadCorners(road.points,width,road.junctionPoints||[]);
    const path=sampleRoadPath(curvedPoints,grid,Math.min(ROAD_SAMPLE_STEP,2*grid.radius/(grid.width-1)));if(path.length<2)continue;
    const half=clampRoad(width*.5,.45,14);
    const isPedestrianWay=["footway","path","bridleway","steps","cycleway","pedestrian"].includes(road.type);
    const shoulderWidth=isBridge?0:(isPedestrianWay?0.12:clampRoad(half*.22,.25,1.35));
    const mappedLanes=roadLaneCount(tags,road.type,width);
    const roadBatch=getRoadBatch(surfaceClass,mappedLanes),crossSection=[-1,-.5,0,.5,1];
    // Existing mapped roads follow the authoritative DEM; a global grade clamp can bury
    // switchbacks under the hillside and make them appear disconnected.
    const groundProfile=isBridge?constrainedRoadProfile(path,grid,road.type):path.map(p=>surfaceHeight(p.x,p.z)-grid.base);
    const clearanceRaw=parseFloat(String(tags["bridge:clearance"]||""));
    const bridgeClearance=Number.isFinite(clearanceRaw)?clampRoad(clearanceRaw,2.5,8):3.5;
    const color=colourArray(0xffffff);
    const start=roadBatch.vertices,shoulderStart=shoulderVertices,wallStart=wallVertices,railStart=railVertices;
    let previousPierDistance=-Infinity,cumulative=0;
    for(let i=0;i<path.length;i++){
      const p=path[i],before=path[Math.max(0,i-1)],after=path[Math.min(path.length-1,i+1)];
      let dx=after.x-before.x,dz=after.z-before.z,len=Math.hypot(dx,dz);if(len<.01)len=1;
      const nx=-dz/len,nz=dx/len;
      if(i>0)cumulative+=Math.hypot(p.x-path[i-1].x,p.z-path[i-1].z);
      const centreGround=groundProfile[i];
      const lx=p.x+nx*half,lz=p.z+nz*half,rx=p.x-nx*half,rz=p.z-nz*half;
      const leftGround=surfaceHeight(lx,lz)-grid.base,rightGround=surfaceHeight(rx,rz)-grid.base;
      // Limit carriageway crossfall and lift the deck just enough to avoid
      // burying the uphill edge on a cross-slope. The shoulder then grades back
      // into the actual DEM rather than twisting the road surface with it.
      const crossfall=isBridge?0:clampRoad((leftGround-rightGround)/(2*half),-.055,.055);
      const crossSlopeRise=Math.max(0,Math.max(leftGround,rightGround)-centreGround-half*.055+.04);
      const baseY=isBridge?centreGround+bridgeClearance:centreGround+.35+crossSlopeRise;
      const leftY=isBridge?baseY-half*.018:baseY+crossfall*half;
      const rightY=isBridge?baseY+half*.018:baseY-crossfall*half;
      const cx=p.x,cz=p.z,longitudinal=cumulative/roadBatch.tileLength;
      for(const lateral of crossSection){
        const x=cx+nx*half*lateral,z=cz+nz*half*lateral;
        const y=isBridge?baseY-half*.018*lateral:baseY+crossfall*half*lateral;
        roadBatch.positions.push(x,y,z);
        pushColour(roadBatch.colours,color);
        roadBatch.uvs.push((lateral+1)*.5,longitudinal);
      }
      if(i>0){
        const previous=start+(i-1)*crossSection.length,current=start+i*crossSection.length;
        for(let side=0;side<crossSection.length-1;side++){
          const a=previous+side,b=a+1,c=current+side,d=c+1;
          roadBatch.indices.push(a,c,b,c,d,b);
        }
        segments++;roadBatch.segments++;
      }
      if(isBridge){
        const railHeight=.78,railThickness=.22;
        railPos.push(lx,leftY,lz,lx,leftY+railHeight,lz,rx,rightY,rz,rx,rightY+railHeight,rz);
        for(let k=0;k<4;k++)pushColour(railCol,rail);
        if(i>0){
          const a=railStart+(i-1)*4,b=a+1,c=a+2,d=a+3,e=railStart+i*4,f=e+1,g=e+2,h=e+3;
          railIdx.push(a,e,b,e,f,b,c,d,g,d,h,g); 
        }
        if(cumulative-previousPierDistance>=24&&i>0){
          const ground=sampleTerrainSurface(grid,p.x,p.z)-grid.base,pierHeight=baseY-ground;
          if(pierHeight>2&&pierHeight<32){bridgeRecords.push({x:p.x,z:p.z,y:ground+ pierHeight*.5,h:pierHeight});previousPierDistance=cumulative;}
        }
      }else{
        const leftOuterX=p.x+nx*(half+shoulderWidth),leftOuterZ=p.z+nz*(half+shoulderWidth);
        const rightOuterX=p.x-nx*(half+shoulderWidth),rightOuterZ=p.z-nz*(half+shoulderWidth);
        const leftOuterGround=surfaceHeight(leftOuterX,leftOuterZ)-grid.base,rightOuterGround=surfaceHeight(rightOuterX,rightOuterZ)-grid.base;
        const leftBlend=leftOuterGround+.10,rightBlend=rightOuterGround+.10;
        shoulderPos.push(lx,leftY,lz,leftOuterX,leftBlend,leftOuterZ,rx,rightY,rz,rightOuterX,rightBlend,rightOuterZ);
        for(let k=0;k<4;k++)pushColour(shoulderCol,shoulder);
        // Real cut/fill faces are only emitted where the road edge and shoulder
        // meet a meaningful terrain step; tiny decorative strips are omitted.
        const leftWallTop=Math.max(leftY,leftOuterGround)+.08,leftWallBottom=Math.min(leftY,leftOuterGround);
        const rightWallTop=Math.max(rightY,rightOuterGround)+.08,rightWallBottom=Math.min(rightY,rightOuterGround);
        wallPos.push(leftOuterX,leftWallTop,leftOuterZ,leftOuterX,leftWallBottom,leftOuterZ,rightOuterX,rightWallTop,rightOuterZ,rightOuterX,rightWallBottom,rightOuterZ);
        for(let k=0;k<4;k++)pushColour(wallCol,stone);
        if(i>0){
          const a=shoulderStart+(i-1)*4,b=a+1,c=a+2,d=a+3,e=shoulderStart+i*4,f=e+1,g=e+2,h=e+3;
          shoulderIdx.push(a,e,b,e,f,b,c,d,g,d,h,g);
          const wa=wallStart+(i-1)*4,wb=wa+1,wc=wa+2,wd=wa+3,we=wallStart+i*4,wf=we+1,wg=we+2,wh=we+3;
          if(Math.abs(leftY-leftOuterGround)>1.05&&Math.abs(leftY-leftOuterGround)<18){wallIdx.push(wa,wb,we,wb,wf,we);wallSegments++;}
          if(Math.abs(rightY-rightOuterGround)>1.05&&Math.abs(rightY-rightOuterGround)<18){wallIdx.push(wc,wg,wd,wg,wh,wd);wallSegments++;}
        }
      }
    }
    roadBatch.vertices+=path.length*crossSection.length;
    if(isBridge){railVertices+=path.length*4;bridgeCount++;}
    else{shoulderVertices+=path.length*4;wallVertices+=path.length*4;}
  }
  const baseAsphalt=getSurfaceTexture("asphalt");
  // Build actual T/plus-shaped junction pads from the connected OSM arms.
  // The radial outline is the union footprint of short road-width corridors:
  // it follows each approach and fills the corners without circular blobs.
  const intersectionBatches=new Map();
  let intersectionCount=0;
  for(const junction of junctionSections.values()){
    if(junction.roads.size<2)continue;
    const outline=junctionRadialOutline(junction);
    if(outline.length<3)continue;
    const choices=[...junction.surfaceClasses.entries()].sort((a,b)=>b[1]-a[1]);
    const surfaceClass=choices[0]?.[0]||"asphalt";
    let batch=intersectionBatches.get(surfaceClass);
    if(!batch){
      batch={positions:[],indices:[],colours:[],uvs:[]};
      intersectionBatches.set(surfaceClass,batch);
    }
    const base=batch.positions.length/3;
    batch.positions.push(junction.x,sampleTerrainSurface(grid,junction.x,junction.z)-grid.base+.355,junction.z);
    pushColour(batch.colours,[1,1,1]);
    batch.uvs.push(junction.x/18,junction.z/18);
    for(const point of outline){
      batch.positions.push(point.x,sampleTerrainSurface(grid,point.x,point.z)-grid.base+.355,point.z);
      pushColour(batch.colours,[1,1,1]);
      batch.uvs.push(point.x/18,point.z/18);
    }
    for(let i=0;i<outline.length;i++){
      const current=base+1+i,next=base+1+((i+1)%outline.length);
      batch.indices.push(base,current,next);
    }
    intersectionCount++;
  }
  for(const [surfaceClass,batch] of intersectionBatches){
    if(!batch.indices.length)continue;
    if(surfaceClass==="asphalt"){
      const junctionTexture=roadReferenceTexture(1,false,baseAsphalt);
      addRoadMesh(group,batch.positions,batch.indices,batch.colours,"road-intersection-hubs",{roughness:.98},null,batch.uvs,junctionTexture);
    }else{
      const textureName=ROAD_SURFACE_MAP[surfaceClass]||"roadGravel";
      addRoadMesh(group,batch.positions,batch.indices,batch.colours,"road-intersection-hubs-"+surfaceClass,{roughness:1},{
        name:textureName,repeat:ROAD_SURFACE_SCALE[surfaceClass]||.3,strength:.86,projection:"xz"
      },batch.uvs);
    }
  }
  const laneStats={local:0,single:0,double:0};
  for(const [name,batch] of roadBatches){
    if(!batch.indices.length)continue;
    let mesh;
    if(batch.surfaceClass==="asphalt"){
      const laneClass=name.slice("asphalt-".length);
      const texture=roadReferenceTexture(batch.lanes,batch.marked,baseAsphalt);
      mesh=addRoadMesh(group,batch.positions,batch.indices,batch.colours,"road-surfaces-"+name,{roughness:.98},null,batch.uvs,texture);
      if(mesh){mesh.userData.laneClass=laneClass;mesh.userData.laneCount=batch.lanes;laneStats[laneClass]=(laneStats[laneClass]||0)+batch.segments;}
    }else{
      const textureName=ROAD_SURFACE_MAP[batch.surfaceClass]||"roadGravel";
      mesh=addRoadMesh(group,batch.positions,batch.indices,batch.colours,"road-surfaces-"+name,{roughness:1},{
        name:textureName,repeat:ROAD_SURFACE_SCALE[batch.surfaceClass]||.3,strength:.86,projection:"xz"
      },batch.uvs);
      if(mesh){mesh.userData.roadSurface=batch.surfaceClass;mesh.userData.laneClass="unmarked";laneStats[name]=batch.segments;}
    }
  }
  addRoadMesh(group,shoulderPos,shoulderIdx,shoulderCol,"road-shoulders",{roughness:1},{name:"path",repeat:.24,strength:.56,projection:"xz"});
  const closeDetails=new THREE.Group();closeDetails.name="road-close-details";closeDetails.visible=false;
  addRoadMesh(closeDetails,wallPos,wallIdx,wallCol,"cut-fill-retaining-faces",{roughness:1},{name:"rock",repeat:.22,strength:.52});
  addRoadMesh(closeDetails,railPos,railIdx,railCol,"bridge-parapets",{roughness:.9});
  if(bridgeRecords.length){
    const geometry=new THREE.BoxGeometry(1.4,1,1.4),material=new THREE.MeshStandardMaterial({color:0x77766e,roughness:1});
    const piers=new THREE.InstancedMesh(geometry,material,bridgeRecords.length);
    bridgeRecords.forEach((p,i)=>{dummy.position.set(p.x,p.y,p.z);dummy.scale.set(1,p.h,1);dummy.updateMatrix();piers.setMatrixAt(i,dummy.matrix);});
    piers.instanceMatrix.needsUpdate=true;piers.name="bridge-support-piers";closeDetails.add(piers);
  }
  group.add(closeDetails);
  group.userData={segmentCount:segments,bridgeCount,intersectionCount,retainingWallSegments:wallSegments,laneStats,closeDetails};
  return segments||intersectionCount?group:null;
}
function buildingHeight(tags={}){
  const explicit=parseFloat(String(tags.height||tags["building:height"]||"").replace(/[^0-9.]/g,""));
  if(Number.isFinite(explicit)&&explicit>2&&explicit<150)return explicit;
  const levels=parseFloat(tags["building:levels"]||tags.levels||"");
  if(Number.isFinite(levels)&&levels>0&&levels<40)return levels*3;
  const kind=String(tags.building||"").toLowerCase();
  if(["industrial","warehouse","factory"].includes(kind))return 7.5;
  if(["apartments","commercial","office","hotel","hospital","school"].includes(kind))return 11;
  if(["church","cathedral","mosque","temple"].includes(kind))return 13;
  if(["shed","garage","farm_auxiliary"].includes(kind))return 3.2;
  return 6.2;
}
function polygonArea(points){
  let area=0;for(let i=0;i<points.length;i++){const a=points[i],b=points[(i+1)%points.length];area+=a.x*b.z-b.x*a.z;}return area*.5;
}
function convexPolygon(points){
  let sign=0;
  for(let i=0;i<points.length;i++){
    const a=points[i],b=points[(i+1)%points.length],c=points[(i+2)%points.length];
    const cross=(b.x-a.x)*(c.z-b.z)-(b.z-a.z)*(c.x-b.x);
    if(Math.abs(cross)<.001)continue;
    const next=Math.sign(cross);if(sign&&next!==sign)return false;sign=next;
  }
  return sign!==0;
}
function uniqueFootprint(source){
  const pts=[];
  for(const p of source||[]){
    if(!Number.isFinite(p.x)||!Number.isFinite(p.z))continue;
    const last=pts[pts.length-1];if(!last||Math.hypot(last.x-p.x,last.z-p.z)>.12)pts.push({x:p.x,z:p.z});
  }
  if(pts.length>2&&Math.hypot(pts[0].x-pts[pts.length-1].x,pts[0].z-pts[pts.length-1].z)<.5)pts.pop();
  return pts;
}
function parseBuildingColour(value,fallback){
  if(!value)return new THREE.Color(fallback);
  try{const c=new THREE.Color();c.set(String(value));return c;}catch{return new THREE.Color(fallback);}
}
function clipRoofHalf(points,center,axis,sign){
  const output=[];
  for(let i=0;i<points.length;i++){
    const a=points[i],b=points[(i+1)%points.length];
    const da=((a.x-center.x)*axis.x+(a.z-center.z)*axis.z)*sign;
    const db=((b.x-center.x)*axis.x+(b.z-center.z)*axis.z)*sign;
    const ina=da>=-1e-6,inb=db>=-1e-6;
    if(ina)output.push(a);
    if(ina!==inb){
      const t=da/(da-db);
      output.push({x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t});
    }
  }
  return output;
}
function linePolygonIntersections(points,center,axis,target){
  const out=[];
  for(let i=0;i<points.length;i++){
    const a=points[i],b=points[(i+1)%points.length];
    const da=(a.x-center.x)*axis.x+(a.z-center.z)*axis.z-target;
    const db=(b.x-center.x)*axis.x+(b.z-center.z)*axis.z-target;
    if(Math.abs(da)<1e-5)out.push(a);
    if(da*db<0){const t=da/(da-db);out.push({x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t});}
  }
  const unique=[];for(const p of out)if(!unique.some(q=>Math.hypot(p.x-q.x,p.z-q.z)<.08))unique.push(p);
  return unique;
}
function appendRoofPolygon(poly,heightAt,roofPos,roofIdx,roofCol,color){
  if(poly.length<3||poly.length>220)return false;
  const contour=poly.map(p=>new THREE.Vector2(p.x,-p.z));
  let triangles=[];
  try{triangles=THREE.ShapeUtils.triangulateShape(contour,[]);}catch{}
  if(triangles.length){
    const start=roofPos.length/3;
    for(const p of poly){roofPos.push(p.x,heightAt(p)+.035,p.z);pushColour(roofCol,color);}
    for(const tri of triangles)roofIdx.push(start+tri[0],start+tri[1],start+tri[2]);
    return true;
  }
  // Last-resort cap for simple mapped footprints if ear clipping rejects a
  // malformed OSM ring. A centre fan prevents a roofless open-top building.
  let cx=0,cz=0;for(const p of poly){cx+=p.x;cz+=p.z;}cx/=poly.length;cz/=poly.length;
  const centre={x:cx,z:cz},base=roofPos.length/3;
  roofPos.push(cx,heightAt(centre)+.05,cz);pushColour(roofCol,color);
  for(const p of poly){roofPos.push(p.x,heightAt(p)+.05,p.z);pushColour(roofCol,color);}
  for(let i=0;i<poly.length;i++)roofIdx.push(base,base+1+i,base+1+(i+1)%poly.length);
  return true;
}
function buildingSurfaceHeight(grid,x,z){
  return sampleTerrainSurface(grid,x,z);
}
function accessRoadPenalty(segment){
  const tags=segment.tags||{},type=String(segment.type||tags.highway||"").toLowerCase();
  if(["no","private"].includes(String(tags.access||"").toLowerCase()))return Infinity;
  if(["motorway","motorway_link","trunk","trunk_link"].includes(type))return Infinity;
  if(["footway","path","bridleway","steps","cycleway","pedestrian"].includes(type))return 0;
  if(["service","residential","living_street","unclassified","track"].includes(type))return .6;
  if(type==="tertiary"||type==="tertiary_link")return 1.5;
  if(type==="secondary"||type==="secondary_link")return 3.5;
  if(type==="primary"||type==="primary_link")return 6;
  return 2.5;
}
function nearestRoadApproach(point,segments){
  let best=null,bestScore=Infinity;
  for(const segment of segments){
    const penalty=accessRoadPenalty(segment);if(!Number.isFinite(penalty))continue;
    const dx=segment.b.x-segment.a.x,dz=segment.b.z-segment.a.z;
    const lengthSq=dx*dx+dz*dz;if(lengthSq<.01)continue;
    const t=Math.max(0,Math.min(1,((point.x-segment.a.x)*dx+(point.z-segment.a.z)*dz)/lengthSq));
    const x=segment.a.x+t*dx,z=segment.a.z+t*dz,distance=Math.hypot(point.x-x,point.z-z),score=distance+penalty;
    if(score<bestScore){bestScore=score;best={x,z,distance,width:segment.width,type:segment.type,tags:segment.tags};}
  }
  return best;
}
function nearestRoadApproaches(point,segments,limit=6){
  const candidates=[];
  for(const segment of segments){
    const penalty=accessRoadPenalty(segment);if(!Number.isFinite(penalty))continue;
    const dx=segment.b.x-segment.a.x,dz=segment.b.z-segment.a.z,lengthSq=dx*dx+dz*dz;
    if(lengthSq<.01)continue;
    const t=Math.max(0,Math.min(1,((point.x-segment.a.x)*dx+(point.z-segment.a.z)*dz)/lengthSq));
    const x=segment.a.x+t*dx,z=segment.a.z+t*dz,distance=Math.hypot(point.x-x,point.z-z);
    candidates.push({x,z,distance,width:segment.width,type:segment.type,tags:segment.tags,score:distance+penalty});
  }
  candidates.sort((a,b)=>a.score-b.score);
  const result=[];
  for(const candidate of candidates){
    if(result.every(other=>Math.hypot(other.x-candidate.x,other.z-candidate.z)>2.5))result.push(candidate);
    if(result.length>=limit)break;
  }
  return result;
}
function nearestAccessNetworkApproach(point,network,maxDistance=22){
  let best=null,bestDistance=maxDistance;
  for(const path of network)for(let i=0;i<path.length-1;i++){
    const a=path[i],b=path[i+1],dx=b.x-a.x,dz=b.z-a.z,lenSq=dx*dx+dz*dz;
    if(lenSq<.01)continue;
    const t=Math.max(0,Math.min(1,((point.x-a.x)*dx+(point.z-a.z)*dz)/lenSq));
    const x=a.x+t*dx,z=a.z+t*dz,distance=Math.hypot(point.x-x,point.z-z);
    if(distance<bestDistance){bestDistance=distance;best={x,z,distance};}
  }
  return best;
}
function pointSegmentDistance(x,z,a,b){
  const dx=b.x-a.x,dz=b.z-a.z,lenSq=dx*dx+dz*dz;
  if(lenSq<1e-8)return Math.hypot(x-a.x,z-a.z);
  const t=Math.max(0,Math.min(1,((x-a.x)*dx+(z-a.z)*dz)/lenSq));
  return Math.hypot(x-(a.x+t*dx),z-(a.z+t*dz));
}
function insideFootprint(x,z,points){
  let inside=false,minEdge=Infinity;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[j],b=points[i];
    if(((a.z>z)!==(b.z>z))&&(x<(b.x-a.x)*(z-a.z)/(b.z-a.z)+a.x))inside=!inside;
    minEdge=Math.min(minEdge,pointSegmentDistance(x,z,a,b));
  }
  return inside||minEdge<1.05;
}
function makeMinHeap(){const data=[];return {
  get size(){return data.length;},
  push(node){data.push(node);let i=data.length-1;while(i>0){const p=(i-1)>>1;if(data[p].f<=node.f)break;data[i]=data[p];i=p;}data[i]=node;},
  pop(){if(!data.length)return null;const top=data[0],last=data.pop();if(data.length){let i=0;while(true){let child=i*2+1;if(child>=data.length)break;if(child+1<data.length&&data[child+1].f<data[child].f)child++;if(data[child].f>=last.f)break;data[i]=data[child];i=child;}data[i]=last;}return top;}
};}
function findPedestrianPath(start,goal,obstacles,resolution=1.5,grid=null){
  const directDistance=Math.hypot(goal.x-start.x,goal.z-start.z);
  if(directDistance<1.2)return null;
  const cross=(a,b,c)=>(b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x);
  const segmentHits=(a,b,c,d)=>{
    const u=cross(a,b,c),v=cross(a,b,d),w=cross(c,d,a),q=cross(c,d,b);
    return u*v<0&&w*q<0;
  };
  const segmentClear=(a,b)=>{
    for(const poly of obstacles){
      if(Math.max(a.x,b.x)<poly.minX-1.5||Math.min(a.x,b.x)>poly.maxX+1.5||Math.max(a.z,b.z)<poly.minZ-1.5||Math.min(a.z,b.z)>poly.maxZ+1.5)continue;
      if(insideFootprint(a.x,a.z,poly.points)||insideFootprint(b.x,b.z,poly.points))return false;
      for(let i=0;i<poly.points.length;i++){
        const c=poly.points[i],d=poly.points[(i+1)%poly.points.length];
        if(segmentHits(a,b,c,d)||pointSegmentDistance(c.x,c.z,a,b)<1.25||pointSegmentDistance(d.x,d.z,a,b)<1.25||pointSegmentDistance(a.x,a.z,c,d)<1.25||pointSegmentDistance(b.x,b.z,c,d)<1.25)return false;
      }
    }
    return true;
  };
  const terrainClear=(a,b)=>{
    if(!grid||typeof grid.heightAt!=="function")return true;
    const distance=Math.hypot(b.x-a.x,b.z-a.z),steps=Math.max(1,Math.ceil(distance/2));
    let previous=sampleTerrainSurface(grid,a.x,a.z);
    for(let i=1;i<=steps;i++){
      const t=i/steps,x=a.x+(b.x-a.x)*t,z=a.z+(b.z-a.z)*t,current=sampleTerrainSurface(grid,x,z);
      if(Number.isFinite(previous)&&Number.isFinite(current)){
        const grade=Math.abs(current-previous)/(distance/steps);
        if(grade>.9)return false;
      }
      previous=current;
    }
    return true;
  };
  if(directDistance<1.8)return segmentClear(start,goal)&&terrainClear(start,goal)?[start,goal]:null;
  // Open-space connections need no grid search when both footprint clearance and terrain grade are safe.
  if(segmentClear(start,goal)&&terrainClear(start,goal))return [start,goal];
  const margin=Math.min(28,10+directDistance*.28);
  const minX=Math.min(start.x,goal.x)-margin,maxX=Math.max(start.x,goal.x)+margin;
  const minZ=Math.min(start.z,goal.z)-margin,maxZ=Math.max(start.z,goal.z)+margin;
  const cols=Math.ceil((maxX-minX)/resolution)+1,rows=Math.ceil((maxZ-minZ)/resolution)+1;
  if(cols*rows>10000)return null;
  const sx=Math.max(0,Math.min(cols-1,Math.round((start.x-minX)/resolution)));
  const sz=Math.max(0,Math.min(rows-1,Math.round((start.z-minZ)/resolution)));
  const gx=Math.max(0,Math.min(cols-1,Math.round((goal.x-minX)/resolution)));
  const gz=Math.max(0,Math.min(rows-1,Math.round((goal.z-minZ)/resolution)));
  const startId=sz*cols+sx,goalId=gz*cols+gx;
  const blocked=new Uint8Array(cols*rows);
  const nearby=obstacles.filter(poly=>poly.maxX>=minX-resolution&&poly.minX<=maxX+resolution&&poly.maxZ>=minZ-resolution&&poly.minZ<=maxZ+resolution);
  // Reject blocked endpoints rather than drawing a path through a neighbouring
  // structure when a building or wall is too close to the entrance/road verge.
  for(const poly of nearby){
    if(insideFootprint(start.x,start.z,poly.points)||insideFootprint(goal.x,goal.z,poly.points))return null;
  }
  for(let z=0;z<rows;z++)for(let x=0;x<cols;x++){
    const wx=minX+x*resolution,wz=minZ+z*resolution,id=z*cols+x;
    if(id===startId||id===goalId)continue;
    for(const poly of nearby){if(wx<poly.minX-1.2||wx>poly.maxX+1.2||wz<poly.minZ-1.2||wz>poly.maxZ+1.2)continue;
      if(insideFootprint(wx,wz,poly.points)){blocked[id]=1;break;}
    }
  }
  if(blocked[goalId])return null;
  // A* with diagonal corner-cut prevention.
  const total=cols*rows,gScore=new Float64Array(total);gScore.fill(Infinity);
  const parent=new Int32Array(total);parent.fill(-1);
  const closed=new Uint8Array(total),heap=makeMinHeap();
  const heuristic=(x,z)=>Math.hypot(x-gx,z-gz)*resolution;
  gScore[startId]=0;heap.push({id:startId,x:sx,z:sz,g:0,f:heuristic(sx,sz)});
  const dirs=[[-1,0,1],[1,0,1],[0,-1,1],[0,1,1],[-1,-1,1.414],[1,-1,1.414],[-1,1,1.414],[1,1,1.414]];
  let iterations=0,found=false;
  while(heap.size&&iterations++<Math.min(total,8500)){
    const current=heap.pop(),id=current.id;
    if(closed[id]||current.g>gScore[id]+1e-6)continue;
    if(id===goalId){found=true;break;}
    closed[id]=1;
    for(const [dx,dz,cost] of dirs){
      const x=current.x+dx,z=current.z+dz;if(x<0||z<0||x>=cols||z>=rows)continue;
      const next=z*cols+x;if(blocked[next]||closed[next])continue;
      if(dx&&dz&&(blocked[current.z*cols+x]||blocked[z*cols+current.x]))continue;
      const step=resolution*cost;
      let terrainFactor=1;
      if(grid&&typeof grid.heightAt==="function"){
        const fromHeight=sampleTerrainSurface(grid,minX+current.x*resolution,minZ+current.z*resolution);
        const toHeight=sampleTerrainSurface(grid,minX+x*resolution,minZ+z*resolution);
        if(Number.isFinite(fromHeight)&&Number.isFinite(toHeight)){
          const grade=Math.abs(toHeight-fromHeight)/step;
          if(grade>.9)continue;
          terrainFactor=1+grade*2.2+grade*grade*1.6;
        }
      }
      const ng=current.g+step*terrainFactor;
      if(ng>=gScore[next])continue;
      gScore[next]=ng;parent[next]=id;heap.push({id:next,x,z,g:ng,f:ng+heuristic(x,z)});
    }
  }
  if(!found)return null;
  const route=[];let cursor=goalId;
  while(cursor!==-1){const x=cursor%cols,z=Math.floor(cursor/cols);route.push({x:minX+x*resolution,z:minZ+z*resolution});if(cursor===startId)break;cursor=parent[cursor];}
  if(!route.length||route[route.length-1].x<minX)return null;
  route.reverse();route[0]=start;route[route.length-1]=goal;
  // String-pull the grid route while checking clearance against every footprint.
  const clearLine=(a,b)=>{
    if(!segmentClear(a,b)||!terrainClear(a,b))return false;
    const d=Math.hypot(b.x-a.x,b.z-a.z),steps=Math.max(2,Math.ceil(d/.65));
    for(let i=1;i<steps;i++){const t=i/steps,x=a.x+(b.x-a.x)*t,z=a.z+(b.z-a.z)*t;
      for(const poly of nearby){if(x<poly.minX-1.2||x>poly.maxX+1.2||z<poly.minZ-1.2||z>poly.maxZ+1.2)continue;if(insideFootprint(x,z,poly.points))return false;}
    }
    return true;
  };
  const smooth=[route[0]];let anchor=0;
  while(anchor<route.length-1){
    let next=route.length-1;while(next>anchor+1&&!clearLine(route[anchor],route[next]))next--;
    smooth.push(route[next]);anchor=next;
  }
  // Final fail-closed validation, including exact entrance and road endpoint links.
  for(let i=1;i<smooth.length;i++)if(!segmentClear(smooth[i-1],smooth[i])||!terrainClear(smooth[i-1],smooth[i]))return null;
  return smooth;
}
function resampleWalkPath(path,spacing=1.1){
  if(path.length<2)return path.slice();
  const result=[];
  for(let i=0;i<path.length-1;i++){
    const a=path[i],b=path[i+1],len=Math.hypot(b.x-a.x,b.z-a.z),steps=Math.max(1,Math.ceil(len/spacing));
    for(let j=0;j<steps;j++){const t=j/steps;result.push({x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t});}
  }
  result.push(path[path.length-1]);return result;
}
function roadClearanceWidth(road){
  const tags=road.tags||{},type=String(road.type||tags.highway||"").toLowerCase();
  if((tags.tunnel&&tags.tunnel!=="no")||Number(tags.layer)<0||
     (tags.bridge&&tags.bridge!=="no")||Number(tags.layer)>0)return 0;
  // Footpaths, stairs and cycle-only routes do not define a vehicle carriageway.
  if(["footway","path","steps","pedestrian","cycleway","bridleway","corridor","platform"].includes(type))return 0;
  const explicit=parseFloat(String(tags.width||"").replace(/[^0-9.]/g,""));
  const defaults={motorway:13,trunk:10,primary:8,secondary:7,tertiary:5.5,residential:4.5,unclassified:4,living_street:3.5,service:3.2,track:2.8};
  const width=Number.isFinite(explicit)&&explicit>1&&explicit<30?explicit:(defaults[type]||3);
  const half=Math.min(10,width*.5),shoulder=clampBuilding(half*.28,.3,1.25);
  // Reserve the rendered road and shoulder, with a small tolerance for map noise.
  return Math.max(.65,Math.min(12,half+shoulder-.35));
}
function pointInsideBuilding(x,z,points){
  let inside=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[i],b=points[j];
    if(((a.z>z)!==(b.z>z))&&(x<(b.x-a.x)*(z-a.z)/(b.z-a.z)+a.x))inside=!inside;
  }
  return inside;
}
function roadSegmentHitsBuilding(a,b,points){
  if(pointInsideBuilding(a.x,a.z,points)||pointInsideBuilding(b.x,b.z,points))return true;
  const orient=(p,q,r)=>(q.x-p.x)*(r.z-p.z)-(q.z-p.z)*(r.x-p.x);
  const intersects=(p,q,r,s)=>{
    const o1=orient(p,q,r),o2=orient(p,q,s),o3=orient(r,s,p),o4=orient(r,s,q);
    const within=(v,x,y)=>v>=Math.min(x,y)-1e-7&&v<=Math.max(x,y)+1e-7;
    if(Math.abs(o1)<1e-7&&within(r.x,p.x,q.x)&&within(r.z,p.z,q.z))return true;
    if(Math.abs(o2)<1e-7&&within(s.x,p.x,q.x)&&within(s.z,p.z,q.z))return true;
    if(Math.abs(o3)<1e-7&&within(p.x,r.x,s.x)&&within(p.z,r.z,s.z))return true;
    if(Math.abs(o4)<1e-7&&within(q.x,r.x,s.x)&&within(q.z,r.z,s.z))return true;
    return ((o1>0&&o2<0)||(o1<0&&o2>0))&&((o3>0&&o4<0)||(o3<0&&o4>0));
  };
  let best=Infinity;
  for(let i=0;i<points.length;i++){
    const c=points[i],d=points[(i+1)%points.length];
    if(intersects(a,b,c,d))return true;
    best=Math.min(best,
      pointSegmentDistance(a.x,a.z,c,d),
      pointSegmentDistance(b.x,b.z,c,d),
      pointSegmentDistance(c.x,c.z,a,b),
      pointSegmentDistance(d.x,d.z,a,b));
  }
  return best<.001;
}
function findRoadOverlappingBuildings(features,roadFeatures){
  const cellSize=40,segments=[],cells=new Map();
  const cellKey=(x,z)=>Math.floor(x/cellSize)+","+Math.floor(z/cellSize);
  const add=(key,index)=>{let list=cells.get(key);if(!list)cells.set(key,list=[]);list.push(index);};
  for(const road of roadFeatures){
    const clearance=roadClearanceWidth(road),points=road.points||[];
    if(clearance<=0||points.length<2)continue;
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i],length=Math.hypot(b.x-a.x,b.z-a.z);
      if(length<.1)continue;
      const index=segments.length,segment={a,b,clearance,minX:Math.min(a.x,b.x),maxX:Math.max(a.x,b.x),minZ:Math.min(a.z,b.z),maxZ:Math.max(a.z,b.z)};
      segments.push(segment);
      // Long OSM edges are sampled into spatial cells; query expands by one
      // cell so a road corridor is still found when its centreline is nearby.
      const steps=Math.max(1,Math.ceil(length/(cellSize*.35)));
      for(let step=0;step<=steps;step++){
        const t=step/steps,x=a.x+(b.x-a.x)*t,z=a.z+(b.z-a.z)*t;
        add(cellKey(x,z),index);
      }
    }
  }
  const kept=[],rejected=[];
  for(const feature of features){
    const points=uniqueFootprint(feature.points);
    if(points.length<3){rejected.push(feature);continue;}
    const minX=Math.min(...points.map(p=>p.x)),maxX=Math.max(...points.map(p=>p.x));
    const minZ=Math.min(...points.map(p=>p.z)),maxZ=Math.max(...points.map(p=>p.z));
    const x0=Math.floor((minX-cellSize)/cellSize),x1=Math.floor((maxX+cellSize)/cellSize);
    const z0=Math.floor((minZ-cellSize)/cellSize),z1=Math.floor((maxZ+cellSize)/cellSize);
    const candidates=new Set();
    for(let x=x0;x<=x1;x++)for(let z=z0;z<=z1;z++){
      for(const index of cells.get(x+","+z)||[])candidates.add(index);
    }
    let conflict=false;
    for(const index of candidates){
      const segment=segments[index];
      if(segment.maxX<minX-segment.clearance||segment.minX>maxX+segment.clearance||
         segment.maxZ<minZ-segment.clearance||segment.minZ>maxZ+segment.clearance)continue;
      if(roadSegmentHitsBuilding(segment.a,segment.b,points)){
        conflict=true;break;
      }
      let distance=Infinity;
      for(let i=0;i<points.length;i++){
        const a=points[i],b=points[(i+1)%points.length];
        distance=Math.min(distance,
          pointSegmentDistance(segment.a.x,segment.a.z,a,b),
          pointSegmentDistance(segment.b.x,segment.b.z,a,b),
          pointSegmentDistance(a.x,a.z,segment.a,segment.b),
          pointSegmentDistance(b.x,b.z,segment.a,segment.b));
        if(distance<segment.clearance)break;
      }
      if(distance<segment.clearance){conflict=true;break;}
    }
    (conflict?rejected:kept).push(feature);
  }
  return {features:kept,removed:rejected.length};
}
export function prepareBuildingsForRoads(features,roadFeatures){
  return findRoadOverlappingBuildings(features,roadFeatures);
}
const BUILDING_DETAIL_MATERIALS=(()=>{
  const shared=material=>{
    material.userData=material.userData||{};
    material.userData.earthstreamSharedMaterial=true;
    material.toneMapped=true;
    return material;
  };
  return {
    solar:shared(new THREE.MeshStandardMaterial({color:0x183650,roughness:.26,metalness:.48})),
    frame:shared(new THREE.MeshStandardMaterial({color:0xb5bdc0,roughness:.4,metalness:.72})),
    green:shared(new THREE.MeshStandardMaterial({color:0x4b7c43,roughness:.96})),
    planter:shared(new THREE.MeshStandardMaterial({color:0x5b5747,roughness:1})),
    hvac:shared(new THREE.MeshStandardMaterial({color:0xa5a9a6,roughness:.72,metalness:.24})),
    fan:shared(new THREE.MeshStandardMaterial({color:0x555e60,roughness:.55,metalness:.52})),
    glass:shared(new THREE.MeshPhysicalMaterial({color:0x8eb4c4,roughness:.15,metalness:.18,transparent:true,opacity:.78,depthWrite:false,side:THREE.DoubleSide})),
    louver:shared(new THREE.MeshStandardMaterial({color:0x7a8385,roughness:.65,metalness:.48})),
    awning:shared(new THREE.MeshStandardMaterial({color:0x687f58,roughness:.86})),
    sign:shared(new THREE.MeshStandardMaterial({color:0xd1c7ae,roughness:.8}))
  };
})();

function buildingSurfaceBatch(batches,style){
  let batch=batches.get(style);
  if(!batch){batch={positions:[],indices:[],colours:[],uvs:[]};batches.set(style,batch);}
  return batch;
}
function chooseBuildingStyles(tags,context={},seed=0,height=6){
  const kind=String(tags.building||"yes").toLowerCase();
  const use=String(tags["building:use"]||tags.use||tags.amenity||tags.shop||"").toLowerCase();
  const architecture=String(tags["building:architecture"]||tags.architecture||"").toLowerCase();
  const material=String(tags["building:material"]||tags["building:facade:material"]||tags["building:cladding"]||tags.material||"").toLowerCase();
  const roofMaterial=String(tags["roof:material"]||tags["building:roof:material"]||"").toLowerCase();
  const roofShape=String(tags["roof:shape"]||tags["building:roof:shape"]||"").toLowerCase();
  const historic=tags.historic||tags["heritage"]||tags["building:historic"];
  const highland=!!context.highland;
  const tropical=!!context.tropical;
  const cold=!!context.cold;
  const urban=!!context.urban;
  const isIndustrial=["industrial","warehouse","factory","manufacture","hangar"].includes(kind)||["industrial","manufacturing","warehouse"].includes(use);
  const isCommercial=["commercial","retail","office","hotel","supermarket","mall"].includes(kind)||!!tags.shop||["retail","commercial","office"].includes(use);
  const isResidential=["yes","house","detached","residential","semidetached_house","terrace","apartments","dormitory"].includes(kind)||["residential","apartments"].includes(use);
  const isTraditional=!!historic||["cabin","hut","chalet","farm","farmhouse","farm_auxiliary","barn","cottage"].includes(kind)||["vernacular","traditional","cottage"].includes(architecture);
  const hash=((Math.imul((Math.floor(Math.abs(seed)*10)+Math.abs(Math.floor(Number(tags.id)||0)))|0,374761393)>>>0)%1000)/1000;
  let roof="roofClay";
  if(/glass|glazed|polycarbonate/.test(roofMaterial))roof="roofGlass";
  else if(/solar|photovoltaic|pv/.test(roofMaterial)||tags["generator:source"]==="solar")roof="roofSolar";
  else if(/grass|green|sedum|vegetated|living/.test(roofMaterial)||tags["roof:vegetation"])roof="roofGreen";
  else if(/thatch|reed|straw|palm/.test(roofMaterial))roof="roofThatch";
  else if(/slate/.test(roofMaterial))roof="roofSlate";
  else if(/asphalt|shingle|bitumen|tar|felt/.test(roofMaterial))roof="roofAsphalt";
  else if(/metal|steel|iron|corrugated|zinc|aluminium|sheet|eternit|fibrocement/.test(roofMaterial))roof="roofMetal";
  else if(/gravel|pebble/.test(roofMaterial))roof="roofGravel";
  else if(/concrete|cement/.test(roofMaterial))roof="roofConcrete";
  else if(["stadium","sports_hall","sports_centre","pavilion","tent","arena"].includes(kind)||/membrane|tensile|fabric/.test(architecture))roof="roofMembrane";
  else if(isIndustrial)roof=(height>9||hash>.48)?"roofConcrete":"roofMetal";
  else if(isCommercial){
    if(kind==="stadium"||kind==="sports_hall")roof="roofMembrane";
    else if(hash<.22)roof="roofSolar";
    else if(hash<.42)roof="roofGreen";
    else roof=height>14?"roofGravel":"roofConcrete";
  }else if(isTraditional&&height<7.5)roof=tags["roof:shape"]==="flat"?"roofMetal":(highland?"roofSlate":"roofThatch");
  else if(isResidential){
    if(highland&&height<12)roof="roofSlate";
    else if(cold)roof="roofAsphalt";
    else if(tropical)roof=hash<.14?"roofAsphalt":"roofClay";
    else roof=hash<.34?"roofAsphalt":"roofClay";
  }else if(roofShape==="flat"||height>15)roof=hash<.42?"roofGravel":"roofConcrete";

  let facade="facadeStucco";
  if(/brick/.test(material))facade="facadeBrick";
  else if(/stone|granite|sandstone|limestone|rock/.test(material))facade="facadeStone";
  else if(/wood|timber|log|plank/.test(material))facade="facadeWood";
  else if(/metal|steel|aluminium|aluminum|cladding|corrugated/.test(material))facade="facadeMetal";
  else if(/concrete|cement|precast/.test(material))facade="facadeConcrete";
  else if(/glass|curtain|glazed/.test(material))facade="facadeGlass";
  else if(/plaster|stucco|render|paint/.test(material))facade="facadeStucco";
  else if(isIndustrial)facade=hash<.38?"facadeLouver":"facadeMetal";
  else if(isCommercial)facade=tags.shop||["retail","supermarket","mall"].includes(kind)?"facadeRetail":(height>18?"facadeGlass":"facadeConcrete");
  else if(isTraditional)facade=highland?"facadeStone":(hash<.52?"facadeWood":"facadeBrick");
  else if(kind==="church"||kind==="cathedral"||kind==="mosque"||kind==="temple"||historic)facade="facadeStone";
  else if(height>=24||(["office","hotel","apartments"].includes(kind)&&height>=16))facade="facadeGlass";
  else if(isResidential)facade=highland?(hash<.62?"facadeStone":"facadeWood"):(urban?(hash<.56?"facadeBrick":"facadeStucco"):(hash<.3?"facadeBrick":"facadeStucco"));
  return {roof,facade,isIndustrial,isCommercial,isResidential,isTraditional};
}
function addBuildingSurfaceMesh(group,batch,name,style,uvScale=0,customUvs=null){
  if(!batch?.indices?.length)return null;
  const material=getBuildingMaterial(style);
  const mesh=meshFrom(batch.positions,batch.indices,batch.colours,material,uvScale,customUvs||batch.uvs);
  mesh.name=name;group.add(mesh);return mesh;
}

export function buildBuildings(features,grid,roadFeatures=[],options={}){
  const detailLevel=Number.isFinite(options.detailLevel)?options.detailLevel:2;
  const detailsOnly=options.detailsOnly===true,buildCloseDetails=detailLevel>=2;
  const buildAccessPaths=buildCloseDetails;
  const group=new THREE.Group();group.name=detailsOnly?"nearby-building-details":"regional-building-architecture";
  const wallBatches=new Map(),roofBatches=new Map(),gableBatches=new Map();
  const foundationPos=[],foundationIdx=[],foundationCol=[],accessPos=[],accessIdx=[],accessCol=[];
  const windowMatrices=[],frameMatrices=[],doorMatrices=[];
  const collisionFootprints=[],accessRecords=[],accessNetwork=[];let accessPathAttempts=0;
  // Reject only footprints that intrude into mapped vehicle-road corridors.
  // Valid frontage buildings and pedestrian-path adjacency are retained.
  const roadClearance=options.roadClearanceResult||findRoadOverlappingBuildings(features,roadFeatures);
  const buildableFeatures=roadClearance.features;
  const roadSegments=[];
  if(buildAccessPaths){
    for(const road of roadFeatures){
      const tags=road.tags||{};
      if((tags.tunnel&&tags.tunnel!=="no")||Number(tags.layer)<0||
         (tags.bridge&&tags.bridge!=="no")||Number(tags.layer)>0)continue;
      const width=roadWidthMeters(tags,road.type);
      for(let i=0;i<road.points.length-1;i++)roadSegments.push({a:road.points[i],b:road.points[i+1],width,type:road.type,tags});
    }
  }
  const obstacleFeatures=options.obstacleFeatures||buildableFeatures;
  const buildingObstacles=buildAccessPaths?obstacleFeatures.map(feature=>{
    const points=uniqueFootprint(feature.points);if(points.length<3)return null;
    return {item:feature,points,minX:Math.min(...points.map(p=>p.x)),maxX:Math.max(...points.map(p=>p.x)),minZ:Math.min(...points.map(p=>p.z)),maxZ:Math.max(...points.map(p=>p.z))};
  }).filter(Boolean):[];
  const balconyDeckMatrices=[],balconyRailMatrices=[],balconyPostMatrices=[],roofEdgeMatrices=[];
  const solarPanelMatrices=[],solarFrameMatrices=[],hvacUnitMatrices=[],hvacFanMatrices=[],skylightMatrices=[],skylightFrameMatrices=[],greenPlanterMatrices=[],greenPlantMatrices=[],storefrontAwningMatrices=[],storefrontSignMatrices=[],louverMatrices=[];
  const wallPalette=[0xc8bda7,0xbdb7a8,0xd1c6b1,0xb5b4a9,0xc9b99e];
  const roofPalette=[0xb08b6e,0xa96f5d,0x92958c,0xb7a58d,0x8f8a7e];
  let foundationVertex=0,buildingCount=0,roofCount=0,foundationSegments=0;
  const dummy=new THREE.Object3D();
  const latitude=Number(options.origin?.lat),settlementDensity=Number(options.settlementDensity)||0;
  const regionContext={highland:Number(options.elevation??grid.base)>850,tropical:Number.isFinite(latitude)&&Math.abs(latitude)<=30,cold:Number.isFinite(latitude)&&Math.abs(latitude)>=40,urban:settlementDensity>70};
  for(const item of buildableFeatures){
    const tags=item.tags||{},pts=uniqueFootprint(item.points);
    if(pts.length<3||pts.length>180||Math.abs(polygonArea(pts))<5)continue;
    let cx=0,cz=0;for(const p of pts){cx+=p.x;cz+=p.z;}cx/=pts.length;cz/=pts.length;
    const footprintGround=pts.map(p=>buildingSurfaceHeight(grid,p.x,p.z));
    const centreGround=buildingSurfaceHeight(grid,cx,cz);
    if(!Number.isFinite(centreGround)||!footprintGround.every(Number.isFinite))continue;
    // Also inspect the interior: a hill crest under a large footprint can sit
    // above every outline vertex and otherwise cut through the building base.
    const minX=Math.min(...pts.map(p=>p.x)),maxX=Math.max(...pts.map(p=>p.x));
    const minZ=Math.min(...pts.map(p=>p.z)),maxZ=Math.max(...pts.map(p=>p.z));
    const footprintArea=Math.max(1,(maxX-minX)*(maxZ-minZ));
    const interiorStep=clampBuilding(Math.sqrt(footprintArea/420),1.5,8);
    let highestGround=Math.max(centreGround,...footprintGround);
    for(let z=minZ+interiorStep*.5;z<maxZ;z+=interiorStep){
      for(let x=minX+interiorStep*.5;x<maxX;x+=interiorStep){
        if(!insideFootprint(x,z,pts))continue;
        const height=buildingSurfaceHeight(grid,x,z);
        if(Number.isFinite(height))highestGround=Math.max(highestGround,height);
      }
    }
    // Keep the floor level while allowing the foundation to follow the actual
    // hillside around every edge, including small interior rises.
    const absoluteGround=highestGround+.12,ground=absoluteGround-grid.base;
    const h=buildingHeight(tags),eaveY=ground+h;
    const kind=String(tags.building||"").toLowerCase();
    const styles=chooseBuildingStyles(tags,regionContext,(Number(item.id)||1)+cx*.013+cz*.017,h);
    const wallBatch=buildingSurfaceBatch(wallBatches,styles.facade);
    const roofBatch=buildingSurfaceBatch(roofBatches,styles.roof);
    const gableBatch=buildingSurfaceBatch(gableBatches,styles.facade);
    const wallPos=wallBatch.positions,wallIdx=wallBatch.indices,wallCol=wallBatch.colours;
    const roofPos=roofBatch.positions,roofIdx=roofBatch.indices,roofCol=roofBatch.colours;
    const gablePos=gableBatch.positions,gableIdx=gableBatch.indices,gableCol=gableBatch.colours;
    let wallVertex=wallPos.length/3;
    const wallColor=parseBuildingColour(tags["building:colour"]||tags.colour,0xffffff);
    const roofColor=parseBuildingColour(tags["roof:colour"],0xffffff);
    const wall=[wallColor.r,wallColor.g,wallColor.b],roof=[roofColor.r,roofColor.g,roofColor.b];
    const pitchedResidential=["yes","house","detached","residential","semidetached_house","terrace"].includes(kind);
    const inferredRoof=pitchedResidential&&h<=10?"gabled":"flat";
    const roofShape=String(tags["roof:shape"]||tags["building:roof:shape"]||inferredRoof).toLowerCase();
    const isConvex=convexPolygon(pts);
    const roofRise=clampBuilding(Number.parseFloat(tags["roof:height"])||Math.min(4.2,Math.max(1.6,h*.38)),1.2,5);
    const roofBoundaryY=new Array(pts.length).fill(eaveY);
    let roofBuilt=false;
    if(isConvex&&["gabled","gable"].includes(roofShape)){
      let xx=0,zz=0,xz=0;for(const p of pts){const dx=p.x-cx,dz=p.z-cz;xx+=dx*dx;zz+=dz*dz;xz+=dx*dz;}
      const angle=.5*Math.atan2(2*xz,xx-zz),u={x:Math.cos(angle),z:Math.sin(angle)},v={x:-u.z,z:u.x};
      const offsets=pts.map(p=>(p.x-cx)*v.x+(p.z-cz)*v.z);
      const maxPositive=Math.max(.1,...offsets),maxNegative=Math.max(.1,...offsets.map(x=>-x));
      const heightAt=p=>{
        const cross=(p.x-cx)*v.x+(p.z-cz)*v.z;
        const max=cross>=0?maxPositive:maxNegative;
        return eaveY+roofRise*(1-Math.min(1,Math.abs(cross)/max));
      };
      for(const sign of [1,-1]){
        const half=clipRoofHalf(pts,{x:cx,z:cz},v,sign);
        roofBuilt=appendRoofPolygon(half,heightAt,roofPos,roofIdx,roofCol,roof)||roofBuilt;
      }
      const along=pts.map(p=>(p.x-cx)*u.x+(p.z-cz)*u.z);
      const minU=Math.min(...along),maxU=Math.max(...along);
      for(const target of [minU,maxU]){
        const ends=linePolygonIntersections(pts,{x:cx,z:cz},u,target);
        if(ends.length>=2){
          ends.sort((a,b)=>((a.x-cx)*v.x+(a.z-cz)*v.z)-((b.x-cx)*v.x+(b.z-cz)*v.z));
          const ridge={x:(ends[0].x+ends[ends.length-1].x)*.5,z:(ends[0].z+ends[ends.length-1].z)*.5};
          const base=gablePos.length/3,low=heightAt(ends[0]),high=heightAt(ridge);
          gablePos.push(ends[0].x,low,ends[0].z,ends[ends.length-1].x,heightAt(ends[ends.length-1]),ends[ends.length-1].z,ridge.x,high,ridge.z);
          for(let k=0;k<3;k++)pushColour(gableCol,wall);
          gableIdx.push(base,base+1,base+2);gableBatch.uvs.push(0,0,Math.hypot(ends[0].x-ends[ends.length-1].x,ends[0].z-ends[ends.length-1].z)*.30,0,.15,roofRise*.30);
        }
      }
      for(let i=0;i<pts.length;i++)roofBoundaryY[i]=heightAt(pts[i]);
    }else if(isConvex&&["hipped","hip","pyramidal"].includes(roofShape)){
      const apex={x:cx,z:cz},start=roofPos.length/3;
      roofPos.push(apex.x,eaveY+roofRise,apex.z);pushColour(roofCol,roof);
      for(const p of pts){roofPos.push(p.x,eaveY,p.z);pushColour(roofCol,roof);}
      for(let i=0;i<pts.length;i++)roofIdx.push(start,start+1+i,start+1+(i+1)%pts.length);
      roofBuilt=true;
    }else if(isConvex&&["skillion","shed"].includes(roofShape)){
      let xx=0,zz=0,xz=0;for(const p of pts){const dx=p.x-cx,dz=p.z-cz;xx+=dx*dx;zz+=dz*dz;xz+=dx*dz;}
      const angle=.5*Math.atan2(2*xz,xx-zz),axis={x:-Math.sin(angle),z:Math.cos(angle)};
      const values=pts.map(p=>(p.x-cx)*axis.x+(p.z-cz)*axis.z),min=Math.min(...values),max=Math.max(...values);
      const rise=Math.max(1.2,roofRise*.85),heightAt=p=>eaveY+rise*((((p.x-cx)*axis.x+(p.z-cz)*axis.z)-min)/Math.max(.1,max-min));
      for(let i=0;i<pts.length;i++)roofBoundaryY[i]=heightAt(pts[i]);
      roofBuilt=appendRoofPolygon(pts,heightAt,roofPos,roofIdx,roofCol,roof);
    }else if(isConvex&&styles.roof==="roofMembrane"&&pts.length>=3){
      const edgeSamples=[];
      for(let edge=0;edge<pts.length;edge++){
        const a=pts[edge],b=pts[(edge+1)%pts.length],count=Math.max(4,Math.ceil(Math.hypot(b.x-a.x,b.z-a.z)/2.8));
        for(let j=0;j<count;j++){const t=j/count;edgeSamples.push({x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t});}
      }
      const slices=8,ringCount=edgeSamples.length,start=roofPos.length/3,apex=start;
      roofPos.push(cx,eaveY+Math.max(2.4,roofRise*1.7),cz);pushColour(roofCol,roof);
      for(let ring=1;ring<=slices;ring++){
        const t=ring/slices,bulge=Math.max(2.4,roofRise*1.7)*(1-t*t);
        for(const edgePoint of edgeSamples){
          roofPos.push(cx+(edgePoint.x-cx)*t,eaveY+bulge,cz+(edgePoint.z-cz)*t);pushColour(roofCol,roof);
        }
      }
      for(let j=0;j<ringCount;j++)roofIdx.push(apex,start+1+j,start+1+(j+1)%ringCount);
      for(let ring=0;ring<slices-1;ring++){
        const inner=start+1+ring*ringCount,outer=inner+ringCount;
        for(let j=0;j<ringCount;j++){
          const a=inner+j,b=inner+(j+1)%ringCount,c=outer+j,d=outer+(j+1)%ringCount;
          roofIdx.push(a,c,b,b,c,d);
        }
      }
      for(let i=0;i<pts.length;i++)roofBoundaryY[i]=eaveY;
      roofBuilt=true;
    }
    if(!roofBuilt){
      const roofTop=eaveY+(roofShape==="flat"?.28:0);
      for(let i=0;i<pts.length;i++)roofBoundaryY[i]=roofTop;
      roofBuilt=appendRoofPolygon(pts,()=>roofTop,roofPos,roofIdx,roofCol,roof);
    }
    if(!roofBuilt)continue;
    roofCount++;
    if(!detailsOnly){
      const flatRoof=roofShape==="flat"||roofShape==="none"||roofShape==="";
      const roofY=roofShape==="flat"?eaveY+.33:eaveY+.20;
      const spanX=maxX-minX,spanZ=maxZ-minZ,area=spanX*spanZ;
      if(styles.roof==="roofSolar"&&flatRoof&&spanX>5&&spanZ>5){
        const panelRows=Math.max(1,Math.min(4,Math.floor((spanZ-2)/2.35))),panelCols=Math.max(1,Math.min(7,Math.floor((spanX-2)/3.05)));
        for(let row=0;row<panelRows;row++)for(let col=0;col<panelCols;col++){
          const x=minX+1.25+col*3.05,z=minZ+1.1+row*2.35;
          if(!insideFootprint(x,z,pts))continue;
          dummy.position.set(x,roofY+.22,z);dummy.rotation.set(-.17,0,0);dummy.scale.set(1.65,.12,1.02);dummy.updateMatrix();
          solarPanelMatrices.push(dummy.matrix.clone());
          for(const side of [-1,1]){
            dummy.position.set(x,roofY+.30,z+side*.49);dummy.rotation.set(-.17,0,0);dummy.scale.set(1.65,.035,.035);dummy.updateMatrix();solarFrameMatrices.push(dummy.matrix.clone());
            dummy.position.set(x+side*.80,roofY+.30,z);dummy.scale.set(.035,.035,.98);dummy.updateMatrix();solarFrameMatrices.push(dummy.matrix.clone());
          }
        }
      }
      if(styles.roof==="roofGreen"&&flatRoof&&spanX>5&&spanZ>5){
        const rows=Math.max(1,Math.min(3,Math.floor((spanZ-2)/3))),cols=Math.max(1,Math.min(5,Math.floor((spanX-2)/3.2)));
        for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
          const x=minX+1.6+col*3.2,z=minZ+1.5+row*3;
          if(!insideFootprint(x,z,pts))continue;
          dummy.position.set(x,roofY+.13,z);dummy.rotation.set(0,0,0);dummy.scale.set(2.25,.18,1.65);dummy.updateMatrix();greenPlanterMatrices.push(dummy.matrix.clone());
          for(let plant=0;plant<4;plant++){
            const px=x+(plant%2?.48:-.48),pz=z+(plant<2?-.34:.34);
            dummy.position.set(px,roofY+.36,pz);dummy.scale.set(.24,.32,.24);dummy.updateMatrix();greenPlantMatrices.push(dummy.matrix.clone());
          }
        }
      }
      if((styles.isCommercial||styles.isIndustrial)&&flatRoof&&area>125){
        const units=Math.max(1,Math.min(5,Math.floor(area/420)));
        for(let unit=0;unit<units;unit++){
          const x=minX+spanX*(.28+(unit%3)*.22),z=minZ+spanZ*(.28+Math.floor(unit/3)*.34);
          if(!insideFootprint(x,z,pts))continue;
          dummy.position.set(x,roofY+.40,z);dummy.rotation.set(0,(unit%2)*Math.PI*.5,0);dummy.scale.set(1.35,.78,1.08);dummy.updateMatrix();hvacUnitMatrices.push(dummy.matrix.clone());
          dummy.position.set(x,roofY+.82,z);dummy.scale.set(.38,.09,.38);dummy.updateMatrix();hvacFanMatrices.push(dummy.matrix.clone());
        }
      }
      if((styles.roof==="roofGlass"||["greenhouse","conservatory","atrium"].includes(kind))&&flatRoof&&spanX>4&&spanZ>4){
        const rows=Math.max(1,Math.min(4,Math.floor((spanZ-1)/2.1))),cols=Math.max(1,Math.min(6,Math.floor((spanX-1)/2.4)));
        for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
          const x=minX+.9+col*2.4,z=minZ+.8+row*2.1;
          if(!insideFootprint(x,z,pts))continue;
          dummy.position.set(x,roofY+.14,z);dummy.rotation.set(0,0,0);dummy.scale.set(2.12,.12,1.82);dummy.updateMatrix();skylightMatrices.push(dummy.matrix.clone());
          for(const side of [-1,1]){
            dummy.position.set(x,roofY+.22,z+side*.9);dummy.scale.set(2.12,.055,.055);dummy.updateMatrix();skylightFrameMatrices.push(dummy.matrix.clone());
            dummy.position.set(x+side*1.04,roofY+.22,z);dummy.scale.set(.055,.055,1.82);dummy.updateMatrix();skylightFrameMatrices.push(dummy.matrix.clone());
          }
          dummy.position.set(x,roofY+.22,z);dummy.scale.set(.055,.055,1.82);dummy.updateMatrix();skylightFrameMatrices.push(dummy.matrix.clone());
        }
      }
    }
    // Thin fascia/eave trim helps pitched roofs read as complete structures.
    if(["gabled","gable","hipped","hip","pyramidal","skillion","shed"].includes(roofShape)){
      for(let edge=0;edge<pts.length;edge++){
        const a=pts[edge],b=pts[(edge+1)%pts.length],dx=b.x-a.x,dz=b.z-a.z,len=Math.hypot(dx,dz);
        if(len<1.8)continue;
        dummy.position.set((a.x+b.x)*.5,(roofBoundaryY[edge]+roofBoundaryY[(edge+1)%pts.length])*.5+.045,(a.z+b.z)*.5);
        dummy.rotation.set(0,Math.atan2(-dz,dx),0);dummy.scale.set(len,.09,.13);dummy.updateMatrix();
        roofEdgeMatrices.push(dummy.matrix.clone());
      }
    }
    if(!detailsOnly){
    // Subdivide every perimeter edge so the skirt follows the actual
    // terrain surface, including changes between original footprint vertices.
    const foundationStep=Math.max(1,Math.min(2.5,2*grid.radius/(grid.width-1)));
    for(let i=0;i<pts.length;i++){
      const a=pts[i],b=pts[(i+1)%pts.length];
      const length=Math.hypot(b.x-a.x,b.z-a.z);
      const count=Math.min(256,Math.max(1,Math.ceil(length/foundationStep)));
      for(let j=0;j<count;j++){
        const t0=j/count,t1=(j+1)/count;
        const x0=a.x+(b.x-a.x)*t0,z0=a.z+(b.z-a.z)*t0;
        const x1=a.x+(b.x-a.x)*t1,z1=a.z+(b.z-a.z)*t1;
        const y0=buildingSurfaceHeight(grid,x0,z0)-grid.base-.15;
        const y1=buildingSurfaceHeight(grid,x1,z1)-grid.base-.15;
        if(!Number.isFinite(y0)||!Number.isFinite(y1)||Math.max(y0,y1)>=ground||Math.min(ground-y0,ground-y1)<.01)continue;
        const base=foundationVertex;
        foundationPos.push(x0,y0,z0,x1,y1,z1,x1,ground,z1,x0,ground,z0);
        const shade=(i+j)%3*.025;
        for(let k=0;k<4;k++)pushColour(foundationCol,[.40+shade,.39+shade,.35+shade]);
        foundationIdx.push(base,base+1,base+2,base,base+2,base+3);
        foundationVertex+=4;foundationSegments++;
      }
    }
    for(let i=0;i<pts.length;i++){
      const a=pts[i],b=pts[(i+1)%pts.length],base=wallVertex;
      const topA=roofBoundaryY[i],topB=roofBoundaryY[(i+1)%pts.length],edgeLength=Math.hypot(b.x-a.x,b.z-a.z);
      wallPos.push(a.x,ground,a.z,b.x,ground,b.z,b.x,topB,b.z,a.x,topA,a.z);
      wallBatch.uvs.push(0,0,edgeLength*.34,0,edgeLength*.34,(topB-ground)*.34,0,(topA-ground)*.34);
      for(let k=0;k<4;k++)pushColour(wallCol,wall);
      wallIdx.push(base,base+1,base+2,base,base+2,base+3);wallVertex+=4;
    }
    }
    if(gableIdx.length){
      // Gable end walls are appended from the per-building temporary section below.
    }
    // Dedicated louver pass for industrial buildings; it does not create domestic-style windows.
    if(buildCloseDetails&&styles.facade==="facadeLouver"){
      const outward=polygonArea(pts)>=0?1:-1;
      for(let edge=0;edge<pts.length;edge++){
        const a=pts[edge],b=pts[(edge+1)%pts.length],dx=b.x-a.x,dz=b.z-a.z,len=Math.hypot(dx,dz);
        if(len<4)continue;
        const nx=dz/len*outward,nz=-dx/len*outward,yaw=Math.atan2(nx,nz);
        const rows=Math.max(4,Math.min(16,Math.round(h/.42))),cols=Math.max(1,Math.min(18,Math.floor(len/1.35)));
        for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
          const t=(col+.5)/cols,y=ground+.42+row*.42;
          if(y>ground+h-.20)continue;
          dummy.position.set(a.x+dx*t+nx*.13,y,a.z+dz*t+nz*.13);
          dummy.rotation.set(0,yaw,0);dummy.scale.set(Math.min(1.25,len/cols*.9),.045,.12);dummy.updateMatrix();
          louverMatrices.push(dummy.matrix.clone());
        }
      }
    }
    // Simple facade apertures: repeat windows by floor and orient them to each wall.
    if(buildCloseDetails&&!["industrial","warehouse","factory","shed","garage","farm_auxiliary"].includes(kind)){
      const area=polygonArea(pts),outward=area>=0?1:-1;
      const floors=Math.max(1,Math.min(8,Math.round(Number(tags["building:levels"])||h/3)));
      const floorHeight=h/floors;
      let longest=-1,frontEdge=0,bestAccessScore=Infinity,entranceRoad=null,entrancePoint=null;
      for(let i=0;i<pts.length;i++){
        const a=pts[i],b=pts[(i+1)%pts.length],dx=b.x-a.x,dz=b.z-a.z,len=Math.hypot(dx,dz);
        if(len>longest){longest=len;frontEdge=i;}
        if(len<2.5)continue;
        const nx=dz/len*outward,nz=-dx/len*outward;
        const midpoint={x:(a.x+b.x)*.5+nx*.55,z:(a.z+b.z)*.5+nz*.55};
        const nearest=nearestRoadApproach(midpoint,roadSegments);
        if(!nearest)continue;
        const clearDistance=Math.max(0,nearest.distance-nearest.width*.5);
        const score=clearDistance-Math.min(len,10)*.035;
        if(clearDistance<=24&&score<bestAccessScore){
          bestAccessScore=score;frontEdge=i;entranceRoad=nearest;
          entrancePoint={x:midpoint.x,z:midpoint.z,nx,nz};
        }
      }
      for(let i=0;i<pts.length;i++){
        const a=pts[i],b=pts[(i+1)%pts.length],dx=b.x-a.x,dz=b.z-a.z,len=Math.hypot(dx,dz);
        if(len<3.2)continue;
        let nx=dz/len*outward,nz=-dx/len*outward;
        const yaw=Math.atan2(nx,nz),slots=Math.max(1,Math.min(4,Math.floor(len/4.4)));
        if(styles.facade==="facadeLouver"&&len>5){
          const slatRows=Math.max(3,Math.min(14,Math.round(h/.48)));
          for(let row=0;row<slatRows;row++){
            const y=ground+.55+row*.42;
            if(y>ground+h-.25)break;
            const count=Math.max(1,Math.min(14,Math.floor(len/1.4)));
            for(let slat=0;slat<count;slat++){
              const t=(slat+.5)/count;
              dummy.position.set(a.x+dx*t+nx*.12,y,a.z+dz*t+nz*.12);
              dummy.rotation.set(0,yaw,0);dummy.scale.set(Math.min(1.35,len/count*.86),.045,.11);dummy.updateMatrix();
              louverMatrices.push(dummy.matrix.clone());
            }
          }
        }
        for(let floor=0;floor<floors;floor++){
          const wy=ground+floor*floorHeight+Math.min(1.55,floorHeight*.5);
          if(wy+1.05>ground+h-.35)continue;
          for(let slot=0;slot<slots;slot++){
            const t=(slot+1)/(slots+1);
            if(i===frontEdge&&floor===0&&Math.abs(t-.5)<.22)continue;
            dummy.position.set(a.x+dx*t+nx*.07,wy,a.z+dz*t+nz*.07);
            dummy.rotation.set(0,yaw,0);dummy.scale.set(1.05,1.32,.16);dummy.updateMatrix();
            frameMatrices.push(dummy.matrix.clone());
            dummy.scale.set(.78,1.05,.08);dummy.position.y=wy;
            dummy.position.x-=nx*.025;dummy.position.z-=nz*.025;dummy.updateMatrix();
            windowMatrices.push(dummy.matrix.clone());
          }
        }
      }
      if(longest>2.2){
        const a=pts[frontEdge],b=pts[(frontEdge+1)%pts.length],dx=b.x-a.x,dz=b.z-a.z,len=Math.hypot(dx,dz),nx=dz/len*outward,nz=-dx/len*outward,yaw=Math.atan2(nx,nz);
        dummy.position.set((a.x+b.x)*.5+nx*.08,ground+1.05,(a.z+b.z)*.5+nz*.08);
        dummy.rotation.set(0,yaw,0);dummy.scale.set(1,2.1,.14);dummy.updateMatrix();doorMatrices.push(dummy.matrix.clone());
        if(styles.isCommercial&&(tags.shop||["retail","commercial","supermarket","mall"].includes(kind))){
          dummy.position.set((a.x+b.x)*.5+nx*.72,ground+2.7,(a.z+b.z)*.5+nz*.72);
          dummy.rotation.set(0,yaw,0);dummy.scale.set(Math.min(len*.72,7.5),.18,1.15);dummy.updateMatrix();storefrontAwningMatrices.push(dummy.matrix.clone());
          dummy.position.set((a.x+b.x)*.5+nx*.19,ground+3.55,(a.z+b.z)*.5+nz*.19);
          dummy.scale.set(Math.min(len*.68,7),.58,.12);dummy.updateMatrix();storefrontSignMatrices.push(dummy.matrix.clone());
        }
        if(entranceRoad&&entrancePoint&&accessPathAttempts++<(options.maxAccessPaths??48)){
          // Begin outside the selected facade and evaluate several nearby roads.
          // Prefer an existing validated walkway when that creates a shorter shared alley.
          const start={x:entrancePoint.x+entrancePoint.nx*.08,z:entrancePoint.z+entrancePoint.nz*.08};
          const obstacles=buildingObstacles.filter(obstacle=>obstacle.item!==item);
          const targets=[];
          for(const road of nearestRoadApproaches(entrancePoint,roadSegments,5)){
            if(road.distance>24)continue;
            const vx=entrancePoint.x-road.x,vz=entrancePoint.z-road.z,dist=Math.hypot(vx,vz);
            if(dist<.1)continue;
            const ux=vx/dist,uz=vz/dist;
            const roadHalf=road.width*.5,roadShoulder=clampBuilding(roadHalf*.28,.3,1.25);
            // Finish slightly inside the road shoulder so the footpath visibly
            // joins the paved road instead of stopping short at a small gap.
            const joinDistance=Math.max(.5,roadHalf+roadShoulder-.22);
            targets.push({kind:"road",x:road.x+ux*joinDistance,z:road.z+uz*joinDistance,road});
          }
          const shared=nearestAccessNetworkApproach(start,accessNetwork,20);
          if(shared)targets.push({kind:"shared",x:shared.x,z:shared.z,road:null});
          let selected=null;
          for(const target of targets){
            const route=findPedestrianPath(start,{x:target.x,z:target.z},obstacles,1.15,grid);
            if(!route||route.length<2)continue;
            const distance=route.reduce((sum,p,index)=>index?sum+Math.hypot(p.x-route[index-1].x,p.z-route[index-1].z):0,0);
            // Shared paths win close ties, avoiding needless parallel walkways.
            const score=distance-(target.kind==="shared"?2.0:0);
            if(!selected||score<selected.score)selected={route,distance,score,target};
          }
          if(selected){
            const route=selected.route,path=resampleWalkPath(route,1.5),pathLength=selected.distance;
            const base=accessPos.length/3,width=.62;
            for(let sample=0;sample<path.length;sample++){
              const p=path[sample],before=path[Math.max(0,sample-1)],after=path[Math.min(path.length-1,sample+1)];
              const dx=after.x-before.x,dz=after.z-before.z,length=Math.max(.001,Math.hypot(dx,dz));
              const nx=-dz/length,nz=dx/length;
              const lx=p.x+nx*width,lz=p.z+nz*width,rx=p.x-nx*width,rz=p.z-nz*width;
              const ly=buildingSurfaceHeight(grid,lx,lz)-grid.base+.28,ry=buildingSurfaceHeight(grid,rx,rz)-grid.base+.28;
              accessPos.push(lx,ly,lz,rx,ry,rz);
              pushColour(accessCol,[.49,.47,.40]);pushColour(accessCol,[.49,.47,.40]);
              if(sample>0){
                const a=base+(sample-1)*2,b=a+1,c=base+sample*2,d=c+1;
                accessIdx.push(a,c,b,b,c,d);
              }
            }
            const networkPath=path.map(p=>({x:p.x,z:p.z}));
            accessNetwork.push(networkPath);
            accessRecords.push({buildingIndex:buildingCount,distance:pathLength,connection:selected.target.kind,roadWidth:selected.target.road?.width??null,waypoints:route.map(p=>({x:p.x,z:p.z}))});
          }
        }
        const residential=["house","detached","residential","semidetached_house","apartments","terrace"].includes(kind);
        if(residential&&floors>=2&&longest>=6){
          const balconyWidth=Math.min(longest*.68,4.8),deckDepth=1.18;
          const tangentX=dx/len,tangentZ=dz/len,midX=(a.x+b.x)*.5,midZ=(a.z+b.z)*.5;
          const deckY=ground+floorHeight+.12,deckOffset=.56,outerOffset=deckOffset+deckDepth*.5-.05;
          dummy.position.set(midX+nx*deckOffset,deckY,midZ+nz*deckOffset);
          dummy.rotation.set(0,yaw,0);dummy.scale.set(balconyWidth,.16,deckDepth);dummy.updateMatrix();balconyDeckMatrices.push(dummy.matrix.clone());
          const railY=deckY+.53;
          dummy.position.set(midX+nx*outerOffset,railY,midZ+nz*outerOffset);
          dummy.rotation.set(0,yaw,0);dummy.scale.set(balconyWidth,.075,.075);dummy.updateMatrix();balconyRailMatrices.push(dummy.matrix.clone());
          for(const side of [-1,1]){
            dummy.position.set(midX+tangentX*side*balconyWidth*.5+nx*deckOffset,railY,midZ+tangentZ*side*balconyWidth*.5+nz*deckOffset);
            dummy.rotation.set(0,yaw,0);dummy.scale.set(.075,.075,deckDepth);dummy.updateMatrix();balconyRailMatrices.push(dummy.matrix.clone());
          }
          const postCount=Math.max(3,Math.min(7,Math.ceil(balconyWidth/0.8)));
          for(let post=0;post<postCount;post++){
            const along=(post/(postCount-1)-.5)*balconyWidth;
            dummy.position.set(midX+tangentX*along+nx*outerOffset,deckY+.27,midZ+tangentZ*along+nz*outerOffset);
            dummy.rotation.set(0,yaw,0);dummy.scale.set(.065,.54,.065);dummy.updateMatrix();balconyPostMatrices.push(dummy.matrix.clone());
          }
          for(const side of [-1,1]){
            dummy.position.set(midX+tangentX*side*balconyWidth*.5+nx*deckOffset,deckY+.27,midZ+tangentZ*side*balconyWidth*.5+nz*deckOffset);
            dummy.rotation.set(0,yaw,0);dummy.scale.set(.065,.54,.065);dummy.updateMatrix();balconyPostMatrices.push(dummy.matrix.clone());
          }
        }
      }
    }
    if(!detailsOnly){
      const footprintRadius=Math.max(...pts.map(point=>Math.hypot(point.x-cx,point.z-cz)));
      collisionFootprints.push({id:item.id??buildingCount,footprint:pts.map(point=>({x:point.x,z:point.z})),center:{x:cx,z:cz},radius:footprintRadius,minY:ground,maxY:eaveY+roofRise});
    }
    buildingCount++;
  }
  if(!detailsOnly){
    for(const [style,batch] of wallBatches)addBuildingSurfaceMesh(group,batch,"building-facade-"+style,style);
    for(const [style,batch] of roofBatches)addBuildingSurfaceMesh(group,batch,"building-roof-"+style,style,.19);
    for(const [style,batch] of gableBatches)addBuildingSurfaceMesh(group,batch,"building-gable-"+style,style,.19);
    addRoadMesh(group,foundationPos,foundationIdx,foundationCol,"building-foundations",{roughness:1},{name:"rock",repeat:.22,strength:.50});
  }
  // Access paths are part of the nearby detail overlay as well as a normal
  // full-detail building build, so they remain visible in detail-only LOD.
  addRoadMesh(group,accessPos,accessIdx,accessCol,"building-access-footpaths",{roughness:1},{name:"path",repeat:.24,strength:.60,projection:"xz"});
  const closeDetails=new THREE.Group();closeDetails.name="building-close-details";closeDetails.visible=detailsOnly;
  if(windowMatrices.length){
    const frames=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({color:0xc1b9a5,roughness:.75}),windowMatrices.length);
    const glass=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({color:0x344b59,roughness:.32,metalness:.12}),windowMatrices.length);
    windowMatrices.forEach((m,i)=>glass.setMatrixAt(i,m));
    frameMatrices.forEach((m,i)=>frames.setMatrixAt(i,m));
    frames.instanceMatrix.needsUpdate=true;glass.instanceMatrix.needsUpdate=true;frames.name="building-window-frames";glass.name="building-window-glass";closeDetails.add(frames,glass);
  }
  if(doorMatrices.length){
    const doors=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({color:0x604632,roughness:.9}),doorMatrices.length);
    doorMatrices.forEach((m,i)=>doors.setMatrixAt(i,m));doors.instanceMatrix.needsUpdate=true;doors.name="building-entrance-doors";closeDetails.add(doors);
  }
  if(roofEdgeMatrices.length){
    const eaves=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({color:0x645d51,roughness:.9}),roofEdgeMatrices.length);
    roofEdgeMatrices.forEach((m,i)=>eaves.setMatrixAt(i,m));eaves.instanceMatrix.needsUpdate=true;eaves.name="pitched-roof-eaves";closeDetails.add(eaves);
  }
  if(balconyDeckMatrices.length){
    const decks=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({color:0x9c9789,roughness:1}),balconyDeckMatrices.length);
    balconyDeckMatrices.forEach((m,i)=>decks.setMatrixAt(i,m));decks.instanceMatrix.needsUpdate=true;decks.name="balcony-decks";closeDetails.add(decks);
  }
  if(balconyRailMatrices.length){
    const rails=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({color:0x756b5b,roughness:.9}),balconyRailMatrices.length);
    balconyRailMatrices.forEach((m,i)=>rails.setMatrixAt(i,m));rails.instanceMatrix.needsUpdate=true;rails.name="balcony-rails";closeDetails.add(rails);
  }
  if(balconyPostMatrices.length){
    const posts=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({color:0x776c5b,roughness:.9}),balconyPostMatrices.length);
    balconyPostMatrices.forEach((m,i)=>posts.setMatrixAt(i,m));posts.instanceMatrix.needsUpdate=true;posts.name="balcony-balusters";closeDetails.add(posts);
  }
  if(louverMatrices.length){
    const louvers=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),BUILDING_DETAIL_MATERIALS.louver,louverMatrices.length);
    louverMatrices.forEach((m,i)=>louvers.setMatrixAt(i,m));louvers.instanceMatrix.needsUpdate=true;louvers.computeBoundingSphere();louvers.name="industrial-facade-louvers";closeDetails.add(louvers);
  }
  if(storefrontAwningMatrices.length){
    const awnings=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),BUILDING_DETAIL_MATERIALS.awning,storefrontAwningMatrices.length);
    storefrontAwningMatrices.forEach((m,i)=>awnings.setMatrixAt(i,m));awnings.instanceMatrix.needsUpdate=true;awnings.computeBoundingSphere();awnings.name="retail-storefront-canopies";closeDetails.add(awnings);
  }
  if(storefrontSignMatrices.length){
    const signs=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),BUILDING_DETAIL_MATERIALS.sign,storefrontSignMatrices.length);
    storefrontSignMatrices.forEach((m,i)=>signs.setMatrixAt(i,m));signs.instanceMatrix.needsUpdate=true;signs.computeBoundingSphere();signs.name="retail-storefront-signboards";closeDetails.add(signs);
  }
  if(!detailsOnly){
    const addRoofInstances=(matrices,name,geometry,material)=>{
      if(!matrices.length)return;
      const mesh=new THREE.InstancedMesh(geometry,material,matrices.length);
      matrices.forEach((matrix,index)=>mesh.setMatrixAt(index,matrix));
      mesh.instanceMatrix.needsUpdate=true;mesh.computeBoundingSphere();mesh.name=name;
      group.add(mesh);
    };
    addRoofInstances(solarPanelMatrices,"commercial-solar-panel-arrays",new THREE.BoxGeometry(1,1,1),BUILDING_DETAIL_MATERIALS.solar);
    addRoofInstances(solarFrameMatrices,"solar-array-aluminium-frames",new THREE.BoxGeometry(1,1,1),BUILDING_DETAIL_MATERIALS.frame);
    addRoofInstances(greenPlanterMatrices,"eco-roof-planter-beds",new THREE.BoxGeometry(1,1,1),BUILDING_DETAIL_MATERIALS.planter);
    addRoofInstances(greenPlantMatrices,"eco-roof-low-planting",new THREE.IcosahedronGeometry(1,1),BUILDING_DETAIL_MATERIALS.green);
    addRoofInstances(hvacUnitMatrices,"commercial-rooftop-hvac",new THREE.BoxGeometry(1,1,1),BUILDING_DETAIL_MATERIALS.hvac);
    addRoofInstances(hvacFanMatrices,"rooftop-hvac-fans",new THREE.CylinderGeometry(.5,.5,1,12),BUILDING_DETAIL_MATERIALS.fan);
    addRoofInstances(skylightMatrices,"glass-atrium-skylights",new THREE.BoxGeometry(1,1,1),BUILDING_DETAIL_MATERIALS.glass);
    addRoofInstances(skylightFrameMatrices,"glass-atrium-skylight-frames",new THREE.BoxGeometry(1,1,1),BUILDING_DETAIL_MATERIALS.frame);
  }
  group.add(closeDetails);
  group.userData={buildingCount,sourceBuildingCount:features.length,roadClearanceRemoved:roadClearance.removed,roofCount,foundationSegments,windowCount:windowMatrices.length,doorCount:doorMatrices.length,balconyCount:balconyDeckMatrices.length,roofEaveCount:roofEdgeMatrices.length,accessPathCount:accessRecords.length,sharedPathCount:accessRecords.filter(record=>record.connection==="shared").length,roadLinkedPathCount:accessRecords.filter(record=>record.connection==="road").length,collisionFootprints,accessRecords,closeDetails};
  if(!buildingCount&&!roadClearance.removed)return null;
  return group;
}
function clampBuilding(value,min,max){return Math.max(min,Math.min(max,value));}
export function buildWaterAreas(features,grid,waterways=[]){
  const positions=[],indices=[],colours=[],waterColour=colourArray(0x477f8c);
  // Standing water has a level surface. Use a robust shoreline median so DEM
  // noise does not make lakes tilt or copy the slope of the surrounding hills.
  for(const item of features.filter(f=>f.type==="water")){
    let pts=item.points.slice();if(pts.length>3&&Math.hypot(pts[0].x-pts[pts.length-1].x,pts[0].z-pts[pts.length-1].z)<1)pts.pop();
    if(pts.length<3||pts.length>250)continue;
    const contour=pts.map(p=>new THREE.Vector2(p.x,-p.z));let triangles;try{triangles=THREE.ShapeUtils.triangulateShape(contour,[]);}catch{continue;}
    if(!triangles.length)continue;
    const levels=pts.map(p=>sampleTerrainSurface(grid,p.x,p.z)).filter(Number.isFinite).sort((a,b)=>a-b);
    if(!levels.length)continue;
    const level=levels[Math.floor((levels.length-1)*.5)]-grid.base+.14,start=positions.length/3;
    for(const p of pts){positions.push(p.x,level,p.z);pushColour(colours,waterColour);}
    for(const tri of triangles)indices.push(start+tri[0],start+tri[1],start+tri[2]);
  }
  // OSM waterways are centreline features, not lake polygons. Build narrow
  // adaptive ribbons which bend with downhill/uphill terrain between source nodes.
  const defaultWidths={river:7,canal:5,stream:1.8,ditch:1.1,drain:1.1,brook:1.4};
  for(const way of waterways||[]){
    const source=way.points||[],tags=way.tags||{};
    if(source.length<2)continue;
    const rawWidth=parseFloat(String(tags.width||"").replace(/[^0-9.]/g,""));
    const width=clampBuilding(Number.isFinite(rawWidth)&&rawWidth>.35&&rawWidth<80?rawWidth:(defaultWidths[tags.waterway]||2),.7,32);
    const path=sampleRoadPath(source,grid,3.5);if(path.length<2)continue;
    const start=positions.length/3,half=width*.5;
    for(let i=0;i<path.length;i++){
      const p=path[i],before=path[Math.max(0,i-1)],after=path[Math.min(path.length-1,i+1)];
      const dx=after.x-before.x,dz=after.z-before.z,length=Math.max(.001,Math.hypot(dx,dz));
      const nx=-dz/length,nz=dx/length;
      const lx=p.x+nx*half,lz=p.z+nz*half,rx=p.x-nx*half,rz=p.z-nz*half;
      const centreY=sampleTerrainSurface(grid,p.x,p.z)-grid.base+.14;
      const leftBank=sampleTerrainSurface(grid,lx,lz)-grid.base;
      const rightBank=sampleTerrainSurface(grid,rx,rz)-grid.base;
      const leftY=Math.max(centreY,Math.min(centreY+.5,leftBank+.02));
      const rightY=Math.max(centreY,Math.min(centreY+.5,rightBank+.02));
      positions.push(lx,leftY,lz,rx,rightY,rz);
      pushColour(colours,waterColour);pushColour(colours,waterColour);
      if(i>0){
        const a=start+(i-1)*2,b=a+1,c=start+i*2,d=c+1;
        indices.push(a,c,b,b,c,d);
      }
    }
  }
  if(!indices.length)return null;
  const mesh=meshFrom(positions,indices,colours,new THREE.MeshStandardMaterial({vertexColors:true,roughness:.3,metalness:.05,transparent:true,opacity:.9,side:THREE.DoubleSide}));
  mesh.name="surface-water-bodies-and-rivers";return mesh;
}
export function buildTrees(points,grid,grassPoints=[]){
  if(!points.length&&!grassPoints.length)return null;
  const group=new THREE.Group();group.name="ecological-vegetation";
  const broadleaf=points.filter(p=>p.kind!=="shrub"&&p.species!=="conifer");
  const conifers=points.filter(p=>p.kind!=="shrub"&&p.species==="conifer");
  const shrubs=points.filter(p=>p.kind==="shrub");
  const dummy=new THREE.Object3D(),color=new THREE.Color();
  const trunkGeo=new THREE.CylinderGeometry(.13,.25,1,6);
  const barkSource=getSurfaceTexture("bark"),barkMap=barkSource?.clone()||null;
  if(barkMap){barkMap.wrapS=THREE.RepeatWrapping;barkMap.wrapT=THREE.RepeatWrapping;barkMap.repeat.set(1,1);barkMap.needsUpdate=true;}
  const trunkMat=new THREE.MeshStandardMaterial({color:0x8a795f,map:barkMap,roughness:1});
  const trunkRecords=[...broadleaf,...conifers];
  if(trunkRecords.length){
    const trunks=new THREE.InstancedMesh(trunkGeo,trunkMat,trunkRecords.length);
    trunkRecords.forEach((p,i)=>{
      const s=clampBuilding(p.scale||1,.55,1.7),base=sampleTerrainSurface(grid,p.x,p.z)-grid.base;
      const isPine=p.species==="conifer"||(p.species!=="broadleaf"&&grid.base+base>850&&(i%5<3));
      const height=(isPine?7.1:5.4)*s;
      dummy.position.set(p.x,base+height*.34,p.z);dummy.rotation.set(0,0,0);
      dummy.scale.set(.9*s,height*.68,.9*s);dummy.updateMatrix();trunks.setMatrixAt(i,dummy.matrix);
    });
    trunks.instanceMatrix.needsUpdate=true;trunks.name="vegetation-trunks";group.add(trunks);
  }
  if(broadleaf.length){
    const geo=new THREE.IcosahedronGeometry(1,1);
    const mat=new THREE.MeshStandardMaterial({color:0xffffff,roughness:1});
    const canopy=new THREE.InstancedMesh(geo,mat,broadleaf.length);
    broadleaf.forEach((p,i)=>{
      const s=clampBuilding(p.scale||1,.55,1.7),base=sampleTerrainSurface(grid,p.x,p.z)-grid.base,height=5.4*s;
      dummy.position.set(p.x,base+height*.72,p.z);dummy.rotation.set((i%3)*.07,(i*2.399)%6.28,(i%4)*.05);
      dummy.scale.set((1.75+(i%4)*.12)*s,(1.35+(i%3)*.13)*s,(1.65+(i%5)*.08)*s);
      dummy.updateMatrix();canopy.setMatrixAt(i,dummy.matrix);
      color.setHSL(.29+(i%9)*.006,.42,.36+(i%5)*.018);canopy.setColorAt(i,color);
    });
    canopy.instanceMatrix.needsUpdate=true;if(canopy.instanceColor)canopy.instanceColor.needsUpdate=true;canopy.name="broadleaf-canopy-instances";group.add(canopy);
  }
  if(conifers.length){
    const geo=new THREE.ConeGeometry(1,1,8,3);
    const mat=new THREE.MeshStandardMaterial({color:0xffffff,roughness:1});
    const canopy=new THREE.InstancedMesh(geo,mat,conifers.length);
    conifers.forEach((p,i)=>{
      const s=clampBuilding(p.scale||1,.55,1.7),base=sampleTerrainSurface(grid,p.x,p.z)-grid.base,height=7.1*s;
      dummy.position.set(p.x,base+height*.66,p.z);dummy.rotation.set(0,(i*2.399)%6.28,0);
      dummy.scale.set(1.55*s,height*.62,1.55*s);dummy.updateMatrix();canopy.setMatrixAt(i,dummy.matrix);
      color.setHSL(.32+(i%5)*.008,.46,.30+(i%4)*.016);canopy.setColorAt(i,color);
    });
    canopy.instanceMatrix.needsUpdate=true;if(canopy.instanceColor)canopy.instanceColor.needsUpdate=true;canopy.name="conifer-canopy-instances";group.add(canopy);
  }
  if(shrubs.length){
    const geo=new THREE.DodecahedronGeometry(1,0),mat=new THREE.MeshStandardMaterial({color:0xffffff,roughness:1});
    const instances=new THREE.InstancedMesh(geo,mat,shrubs.length);
    shrubs.forEach((p,i)=>{
      const s=clampBuilding(p.scale||1,.4,1.2),base=sampleTerrainSurface(grid,p.x,p.z)-grid.base;
      dummy.position.set(p.x,base+.48*s,p.z);dummy.rotation.set(0,(i*1.73)%6.28,0);
      dummy.scale.set(1.05*s,.58*s,.92*s);dummy.updateMatrix();instances.setMatrixAt(i,dummy.matrix);
      color.setHSL(.25+(i%6)*.012,.42,.36+(i%4)*.018);instances.setColorAt(i,color);
    });
    instances.instanceMatrix.needsUpdate=true;if(instances.instanceColor)instances.instanceColor.needsUpdate=true;instances.name="low-shrub-instances";group.add(instances);
  }
  if(grassPoints.length){
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute("position",new THREE.Float32BufferAttribute([
      -.15,0,0,.15,0,0,0,.62,0,
      0,0,-.15,0,0,.15,0,.62,0,
      -.11,0,-.11,.11,0,.11,0,.54,0
    ],3));
    geometry.setIndex([0,1,2,3,4,5,6,7,8]);geometry.computeVertexNormals();
    const material=new THREE.MeshStandardMaterial({color:0xffffff,roughness:1,side:THREE.DoubleSide});
    const instances=new THREE.InstancedMesh(geometry,material,grassPoints.length);
    instances.name="grassland-tuft-instances";
    grassPoints.forEach((p,i)=>{
      const scale=clampBuilding(p.scale||1,.55,1.65),base=sampleTerrainSurface(grid,p.x,p.z)-grid.base;
      dummy.position.set(p.x,base+.025,p.z);
      dummy.rotation.set(0,(i*2.399)%6.283,0);
      dummy.scale.set(.9*scale,scale,.9*scale);dummy.updateMatrix();instances.setMatrixAt(i,dummy.matrix);
      color.setHSL(.25+(i%9)*.009,.48,.43+(i%6)*.018);instances.setColorAt(i,color);
    });
    instances.instanceMatrix.needsUpdate=true;
    if(instances.instanceColor)instances.instanceColor.needsUpdate=true;
    instances.frustumCulled=true;instances.castShadow=false;instances.receiveShadow=false;
    group.add(instances);
  }
  group.userData={broadleafCount:broadleaf.length,coniferCount:conifers.length,shrubCount:shrubs.length,grassCount:grassPoints.length,totalCount:points.length+grassPoints.length};
  return group;
}
