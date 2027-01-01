import * as THREE from "three";

const ROOT="https://earthstream-world.hatchable.site/assets/textures/polyhaven/";
const TERRAIN_ROOT="https://earthstream-world.hatchable.site/assets/textures/";
const FILES={
  asphalt:ROOT+"asphalt-01.jpg",
  asphaltNormal:ROOT+"asphalt-01-normal.jpg",
  asphaltRoughness:ROOT+"asphalt-01-roughness.jpg",
  bark:ROOT+"bark-brown-01.jpg",
  path:ROOT+"grass-path-2.jpg",
  terrainGrass:TERRAIN_ROOT+"terrain-lush-grass.jpg",
  terrainForest:TERRAIN_ROOT+"terrain-forest-floor.jpg",
  terrainForestStony:TERRAIN_ROOT+"terrain-poly-rocky-ground.jpg",
  terrainDryGrass:TERRAIN_ROOT+"terrain-dry-grass.jpg",
  terrainFarm:TERRAIN_ROOT+"terrain-poly-farm-furrows.jpg",
  terrainSoil:TERRAIN_ROOT+"terrain-poly-dry-soil.jpg",
  terrainSand:TERRAIN_ROOT+"terrain-poly-sand.jpg",
  terrainRock:TERRAIN_ROOT+"terrain-rock.jpg",
  terrainUrban:TERRAIN_ROOT+"terrain-poly-urban-pavement.jpg",
  terrainSnow:TERRAIN_ROOT+"terrain-poly-snow-field.jpg",
  terrainWet:TERRAIN_ROOT+"terrain-wet-soil.jpg"
};
let textures={};

const buildingMaterialDefinitions={
  roofClay:{map:"https://earthstream-world.hatchable.site/assets/buildings/clay-roof-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/clay-roof-normal-2k.jpg",roughness:.88,repeat:1.8},
  roofAsphalt:{map:"https://earthstream-world.hatchable.site/assets/buildings/asphalt-shingle-roof-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/asphalt-shingle-roof-normal-2k.jpg",roughness:.9,repeat:2.1},
  roofSlate:{map:"https://earthstream-world.hatchable.site/assets/buildings/slate-roof-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/slate-roof-normal-2k.jpg",roughness:.96,repeat:1.9},
  roofThatch:{map:"https://earthstream-world.hatchable.site/assets/buildings/thatch-roof-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/thatch-roof-normal-2k.jpg",roughness:1,repeat:1.45},
  roofGreen:{map:"https://earthstream-world.hatchable.site/assets/buildings/eco-roof-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/eco-roof-normal-2k.jpg",roughness:1,repeat:1.2},
  roofConcrete:{map:"https://earthstream-world.hatchable.site/assets/buildings/concrete-facade-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/concrete-facade-normal-2k.jpg",roughness:.94,repeat:1.35},
  roofMetal:{map:"https://earthstream-world.hatchable.site/assets/buildings/corrugated-roof-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/corrugated-roof-normal-2k.jpg",roughness:.68,metalness:.28,repeat:1.65},
  roofGlass:{color:0x86aab7,roughness:.16,metalness:.2,transparent:true,opacity:.78,depthWrite:false},
  roofSolar:{map:"https://earthstream-world.hatchable.site/assets/buildings/concrete-facade-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/concrete-facade-normal-2k.jpg",roughness:.78,metalness:.12,repeat:1.35},
  roofGravel:{map:"https://earthstream-world.hatchable.site/assets/buildings/gravel-roof-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/gravel-roof-normal-2k.jpg",roughness:1,repeat:1.5},
  roofMembrane:{color:0xe5e1d3,roughness:.72,metalness:.04},
  facadeGlass:{color:0x7895a1,roughness:.17,metalness:.24,transparent:true,opacity:.76,depthWrite:false},
  facadeBrick:{map:"https://earthstream-world.hatchable.site/assets/buildings/brick-facade-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/brick-facade-normal-2k.jpg",roughness:.94,repeat:1.8},
  facadeConcrete:{map:"https://earthstream-world.hatchable.site/assets/buildings/concrete-facade-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/concrete-facade-normal-2k.jpg",roughness:.96,repeat:1.8},
  facadeStucco:{map:"https://earthstream-world.hatchable.site/assets/buildings/stucco-facade-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/stucco-facade-normal-2k.jpg",roughness:.94,repeat:1.7},
  facadeMetal:{map:"https://earthstream-world.hatchable.site/assets/buildings/metal-cladding-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/metal-cladding-normal-2k.jpg",roughness:.55,metalness:.32,repeat:1.8},
  facadeStone:{map:"https://earthstream-world.hatchable.site/assets/buildings/stone-facade-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/stone-facade-normal-2k.jpg",roughness:1,repeat:1.25},
  facadeWood:{map:"https://earthstream-world.hatchable.site/assets/buildings/wood-facade-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/wood-facade-normal-2k.jpg",roughness:.9,repeat:1.65},
  facadeRetail:{map:"https://earthstream-world.hatchable.site/assets/buildings/stucco-facade-2k.jpg",roughness:.82,repeat:1.8},
  facadeLouver:{map:"https://earthstream-world.hatchable.site/assets/buildings/industrial-facade-2k.jpg",normal:"https://earthstream-world.hatchable.site/assets/buildings/industrial-facade-normal-2k.jpg",roughness:.82,metalness:.16,repeat:1.9},
  facadeMembrane:{color:0xdad9cf,roughness:.76}
};
const buildingMaterialCache=new Map();
const buildingTextureCache=new Map();
const buildingTextureQueue=[];
const buildingImageLoader=new THREE.ImageLoader();
let activeBuildingTextureLoads=0;
const maxBuildingTextureLoads=typeof matchMedia==="function"&&matchMedia("(pointer: coarse)").matches?2:4;
function pumpBuildingTextureQueue(){
  while(activeBuildingTextureLoads<maxBuildingTextureLoads&&buildingTextureQueue.length){
    const request=buildingTextureQueue.shift();activeBuildingTextureLoads++;
    buildingImageLoader.load(request.url,image=>{
      const texture=request.texture;
      texture.image=image;
      texture.colorSpace=request.normal?THREE.NoColorSpace:THREE.SRGBColorSpace;
      texture.wrapS=THREE.RepeatWrapping;texture.wrapT=THREE.RepeatWrapping;
      texture.magFilter=THREE.LinearFilter;texture.minFilter=THREE.LinearMipmapLinearFilter;
      texture.generateMipmaps=true;texture.anisotropy=maxBuildingTextureLoads===2?2:4;
      texture.userData.earthstreamShared=true;texture.userData.earthstreamLoaded=true;
      texture.needsUpdate=true;
      activeBuildingTextureLoads--;pumpBuildingTextureQueue();
    },undefined,error=>{
      request.texture.userData.loadError=String(error?.message||error||"Texture load failed");
      console.warn("Building texture unavailable:",request.url,request.texture.userData.loadError);
      activeBuildingTextureLoads--;pumpBuildingTextureQueue();
    });
  }
}
function loadBuildingTexture(url,normal=false){
  const key=(normal?"n:":"c:")+url;
  if(buildingTextureCache.has(key))return buildingTextureCache.get(key);
  const texture=new THREE.Texture();
  texture.colorSpace=normal?THREE.NoColorSpace:THREE.SRGBColorSpace;
  texture.wrapS=THREE.RepeatWrapping;texture.wrapT=THREE.RepeatWrapping;
  texture.magFilter=THREE.LinearFilter;texture.minFilter=THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps=true;texture.anisotropy=maxBuildingTextureLoads===2?2:4;
  texture.userData.earthstreamShared=true;
  buildingTextureCache.set(key,texture);
  buildingTextureQueue.push({url,normal,texture});
  pumpBuildingTextureQueue();
  return texture;
}
export function getBuildingMaterial(style){
  const key=buildingMaterialDefinitions[style]?style:"facadeStucco";
  if(buildingMaterialCache.has(key))return buildingMaterialCache.get(key);
  const definition=buildingMaterialDefinitions[key];
  const material=new THREE.MeshStandardMaterial({
    color:definition.color??0xffffff,vertexColors:true,
    roughness:definition.roughness??.9,metalness:definition.metalness??0,
    side:THREE.DoubleSide,
    transparent:!!definition.transparent,opacity:definition.opacity??1,
    depthWrite:definition.depthWrite??true
  });
  material.userData.earthstreamSharedMaterial=true;
  material.userData.earthstreamBuildingStyle=key;
  if(definition.map){
    const map=loadBuildingTexture(definition.map,false);
    material.map=map;
  }
  if(definition.normal){
    material.normalMap=loadBuildingTexture(definition.normal,true);
    material.normalScale.set(.52,.52);
  }
  buildingMaterialCache.set(key,material);
  return material;
}

export async function loadSurfaceTextures(renderer){
  const loader=new THREE.TextureLoader();
  const mobile=typeof matchMedia==="function"&&matchMedia("(pointer: coarse)").matches;
  const maxAnisotropy=Math.min(renderer?.capabilities?.getMaxAnisotropy?.()||2,mobile?1:4);
  const queue=Object.entries(FILES),entries=[];
  let cursor=0;
  const loadOne=([name,url])=>new Promise(resolve=>{
    let settled=false;
    const finish=value=>{if(settled)return;settled=true;resolve([name,value]);};
    const timeout=setTimeout(()=>{console.warn("Surface texture timed out:",name);finish(null);},mobile?14000:18000);
    loader.load(url,texture=>{
      clearTimeout(timeout);
      texture.colorSpace=(name.endsWith("Normal")||name.endsWith("Roughness"))?THREE.NoColorSpace:THREE.SRGBColorSpace;
      texture.wrapS=THREE.RepeatWrapping;texture.wrapT=THREE.RepeatWrapping;
      texture.magFilter=THREE.LinearFilter;texture.minFilter=THREE.LinearMipmapLinearFilter;
      texture.generateMipmaps=true;texture.anisotropy=maxAnisotropy;
      texture.userData.earthstreamShared=true;texture.userData.earthstreamSource=name;
      texture.needsUpdate=true;finish(texture);
    },undefined,error=>{
      clearTimeout(timeout);console.warn("Surface texture unavailable:",name,error?.message||error);finish(null);
    });
  });
  const worker=async()=>{while(cursor<queue.length){const item=queue[cursor++];entries.push(await loadOne(item));}};
  await Promise.all(Array.from({length:mobile?3:6},worker));
  textures=Object.fromEntries(entries);

  // Source maps are packed into shared atlases. Mobile uses 256 px tiles
  // to limit decoded texture memory; desktop uses 512 px tiles.
  const tileSize=mobile?256:512;
  const makeAtlas=(tiles,columns,rows,label)=>{
    const canvas=document.createElement("canvas");
    canvas.width=tileSize*columns;canvas.height=tileSize*rows;
    const context=canvas.getContext("2d",{alpha:false});
    if(!context){console.warn("Could not create "+label+" atlas");return null;}
    context.imageSmoothingEnabled=true;context.imageSmoothingQuality="high";
    tiles.forEach(([name,fallback],index)=>{
      const x=(index%columns)*tileSize,y=Math.floor(index/columns)*tileSize;
      context.fillStyle=fallback;context.fillRect(x,y,tileSize,tileSize);
      const source=textures[name]?.image;
      if(source&&(source.naturalWidth||source.width)&&(source.naturalHeight||source.height)){
        try{context.drawImage(source,x,y,tileSize,tileSize);}
        catch(error){console.warn(label+" atlas fallback:",name,error?.message||error);}
      }
    });
    const atlas=new THREE.CanvasTexture(canvas);
    atlas.colorSpace=THREE.SRGBColorSpace;
    atlas.wrapS=THREE.ClampToEdgeWrapping;atlas.wrapT=THREE.ClampToEdgeWrapping;
    atlas.flipY=false;
    atlas.magFilter=THREE.LinearFilter;atlas.minFilter=THREE.LinearMipmapLinearFilter;
    atlas.generateMipmaps=true;atlas.anisotropy=maxAnisotropy;atlas.needsUpdate=true;
    atlas.userData.earthstreamShared=true;
    atlas.userData.earthstreamAtlas=label;
    return atlas;
  };
  const terrainTiles=[
    ["terrainGrass","#73865b"],["terrainForest","#514a36"],
    ["terrainForestStony","#666254"],["terrainDryGrass","#93865c"],
    ["terrainFarm","#89734e"],["terrainSoil","#8a6b4c"],
    ["terrainSand","#c4ad7b"],["terrainRock","#77746b"],
    ["terrainGrass","#719052"],["terrainUrban","#777b7b"],
    ["terrainSnow","#d2d5d3"],["terrainWet","#596d57"]
  ];
  textures.terrainAtlas=makeAtlas(terrainTiles,4,3,"terrain");
  // Turn atlas cell 8 into a natural terraced-hillside surface: grass base with
  // gently curved exposed-soil risers and narrow green terrace lips.
  const terraceCanvas=textures.terrainAtlas?.image;
  const terraceContext=terraceCanvas?.getContext?.("2d");
  if(terraceContext){
    const x=0,y=tileSize*2,base=textures.terrainGrass?.image;
    if(base)terraceContext.drawImage(base,x,y,tileSize,tileSize);
    terraceContext.save();terraceContext.lineCap="round";terraceContext.lineJoin="round";
    for(let i=0;i<6;i++){
      const cy=y+tileSize*(0.13+i*0.145);
      const contour=(offset,color,width)=>{
        terraceContext.beginPath();
        terraceContext.moveTo(x,cy+offset);
        terraceContext.bezierCurveTo(x+tileSize*0.24,cy-tileSize*0.055+offset,x+tileSize*0.68,cy+tileSize*0.045+offset,x+tileSize,cy+offset);
        terraceContext.strokeStyle=color;terraceContext.lineWidth=width;terraceContext.stroke();
      };
      contour(tileSize*0.018,"rgba(72,56,36,0.72)",tileSize*0.055);
      contour(-tileSize*0.018,"rgba(151,116,68,0.78)",tileSize*0.026);
      contour(-tileSize*0.045,"rgba(174,194,116,0.72)",tileSize*0.018);
    }
    terraceContext.restore();textures.terrainAtlas.needsUpdate=true;
  }
  // Roofs and facades use the full-resolution lazy material library above.
  // Only world terrain remains in this atlas; source textures are not reduced.
  textures.rock=textures.terrainRock||null;
  const packedSources=terrainTiles.map(x=>x[0]);
  for(const name of new Set(packedSources)){
    if(name==="terrainRock")continue;
    textures[name]?.dispose();delete textures[name];
  }
  textures.grass=textures.terrainGrass||null;
  textures.forest=textures.terrainForest||null;
  return textures;
}
export function getSurfaceTexture(name){return textures[name]||null;}

export function applyWorldSurface(material,name,{repeat=.125,strength=.56,projection="triplanar"}={}){
  const texture=getSurfaceTexture(name);
  if(!texture)return material;
  const isAtlas=name==="concrete"||name==="roof";
  const atlasGrid=isAtlas?new THREE.Vector2(2,2):new THREE.Vector2(1,1);
  const previousCompile=material.onBeforeCompile;
  const previousKey=material.customProgramCacheKey?.bind(material);
  material.onBeforeCompile=(shader,renderer)=>{
    previousCompile?.call(material,shader,renderer);
    shader.uniforms.uEarthSurfaceMap={value:texture};
    shader.uniforms.uEarthSurfaceRepeat={value:repeat};
    shader.uniforms.uEarthSurfaceStrength={value:strength};
    shader.uniforms.uEarthSurfaceGrid={value:atlasGrid};
    shader.vertexShader=shader.vertexShader.replace("#include <common>","#include <common>\nvarying vec3 vEarthSurfacePosition;\nvarying vec3 vEarthSurfaceNormal;");
    shader.vertexShader=shader.vertexShader.replace("#include <project_vertex>","#include <project_vertex>\nvEarthSurfacePosition=(modelMatrix*vec4(transformed,1.0)).xyz;\nvEarthSurfaceNormal=normalize(mat3(modelMatrix)*objectNormal);");
    shader.fragmentShader=shader.fragmentShader.replace("#include <common>",`#include <common>
varying vec3 vEarthSurfacePosition;
varying vec3 vEarthSurfaceNormal;
uniform sampler2D uEarthSurfaceMap;
uniform float uEarthSurfaceRepeat;
uniform float uEarthSurfaceStrength;
uniform vec2 uEarthSurfaceGrid;
vec3 earthAtlasSample(vec2 uv,float tile){
  vec2 cell=vec2(mod(tile,uEarthSurfaceGrid.x),floor(tile/uEarthSurfaceGrid.x));
  vec2 localUv=clamp(fract(uv),vec2(0.012),vec2(0.988));
  return texture2D(uEarthSurfaceMap,(cell+localUv)/uEarthSurfaceGrid).rgb;
}`);
    const sample=projection==="xz"
      ?"earthAtlasSample(vEarthSurfacePosition.xz*uEarthSurfaceRepeat,earthSurfaceTile)"
      :`(earthAtlasSample(vEarthSurfacePosition.zy*uEarthSurfaceRepeat,earthSurfaceTile)*earthBlend.x+
          earthAtlasSample(vEarthSurfacePosition.xz*uEarthSurfaceRepeat,earthSurfaceTile)*earthBlend.y+
          earthAtlasSample(vEarthSurfacePosition.xy*uEarthSurfaceRepeat,earthSurfaceTile)*earthBlend.z)`;
    const blend=projection==="xz"?"":"vec3 earthBlend=pow(abs(normalize(vEarthSurfaceNormal)),vec3(4.0)); earthBlend/=max(dot(earthBlend,vec3(1.0)),0.0001);";
    const tileSelection=isAtlas
      ?"vec2 earthBuildingCell=floor(vEarthSurfacePosition.xz/128.0); float earthSurfaceTile=mod(abs(earthBuildingCell.x*3.0+earthBuildingCell.y*5.0),4.0);"
      :"float earthSurfaceTile=0.0;";
    shader.fragmentShader=shader.fragmentShader.replace("#include <dithering_fragment>",`
      ${tileSelection}
      ${blend}
      vec3 earthTextureColor=${sample};
      earthTextureColor=earthTextureColor*1.12+vec3(0.025);
      gl_FragColor.rgb*=mix(vec3(1.0),earthTextureColor,uEarthSurfaceStrength);
      #include <dithering_fragment>`);
  };
  material.customProgramCacheKey=()=>((previousKey?previousKey():"")+"|earth-surface-"+name+"-"+projection+"-atlas-v3");
  material.userData=material.userData||{};
  material.userData.earthSurface=name;
  return material;
}

export function applyTerrainSurfaces(material,{repeat=.075,strength=.98,maskRadius=1600}={}){
  const atlas=getSurfaceTexture("terrainAtlas");
  if(!atlas)return material;
  let landcoverTexture=null,landcoverTexture2=null,activeShader=null;
  const previousCompile=material.onBeforeCompile;
  const previousKey=material.customProgramCacheKey?.bind(material);
  material.onBeforeCompile=(shader,renderer)=>{
    previousCompile?.call(material,shader,renderer);
    shader.uniforms.uEarthTerrainAtlas={value:atlas};
    shader.uniforms.uEarthLandcoverMask={value:landcoverTexture||atlas};
    shader.uniforms.uEarthLandcoverMask2={value:landcoverTexture2||atlas};
    shader.uniforms.uEarthHasLandcover={value:landcoverTexture?1:0};
    shader.uniforms.uEarthHasLandcover2={value:landcoverTexture2?1:0};
    shader.uniforms.uEarthTerrainRepeat={value:repeat};
    shader.uniforms.uEarthTerrainStrength={value:strength};
    shader.uniforms.uEarthCoverRadius={value:maskRadius};
    shader.vertexShader=shader.vertexShader.replace("#include <common>",`#include <common>
varying vec3 vEarthTerrainPosition;
varying vec3 vEarthTerrainNormal;
varying vec2 vEarthCoverUv;
uniform float uEarthCoverRadius;`);
    shader.vertexShader=shader.vertexShader.replace("#include <project_vertex>",`#include <project_vertex>
vEarthTerrainPosition=(modelMatrix*vec4(transformed,1.0)).xyz;
vEarthTerrainNormal=normalize(mat3(modelMatrix)*objectNormal);
vEarthCoverUv=vec2(position.x/(2.0*uEarthCoverRadius)+0.5,0.5-position.z/(2.0*uEarthCoverRadius));`);
    shader.fragmentShader=shader.fragmentShader.replace("#include <common>",`#include <common>
varying vec3 vEarthTerrainPosition;
varying vec3 vEarthTerrainNormal;
varying vec2 vEarthCoverUv;
uniform sampler2D uEarthTerrainAtlas;
uniform sampler2D uEarthLandcoverMask;
uniform sampler2D uEarthLandcoverMask2;
uniform float uEarthHasLandcover;
uniform float uEarthHasLandcover2;
uniform float uEarthTerrainRepeat;
uniform float uEarthTerrainStrength;
uniform float uEarthCoverRadius;`);
    shader.fragmentShader=shader.fragmentShader.replace("#include <dithering_fragment>",`
      vec2 earthUv=vEarthTerrainPosition.xz*uEarthTerrainRepeat;
      vec2 earthTileUv=clamp(fract(earthUv),vec2(0.018),vec2(0.982));
      vec2 earthUvGrass=(vec2(0.0,0.0)+earthTileUv)/vec2(4.0,3.0);
      vec2 earthUvForest=(vec2(1.0,0.0)+clamp(fract(earthUv*0.84),vec2(0.018),vec2(0.982)))/vec2(4.0,3.0);
      vec2 earthUvForestStony=(vec2(2.0,0.0)+clamp(fract(earthUv*0.68),vec2(0.018),vec2(0.982)))/vec2(4.0,3.0);
      vec2 earthUvDry=(vec2(3.0,0.0)+clamp(fract(earthUv*0.76),vec2(0.018),vec2(0.982)))/vec2(4.0,3.0);
      vec2 earthUvFarm=(vec2(0.0,1.0)+clamp(fract(earthUv*0.72),vec2(0.018),vec2(0.982)))/vec2(4.0,3.0);
      vec2 earthUvSoil=(vec2(1.0,1.0)+clamp(fract(earthUv*0.62),vec2(0.018),vec2(0.982)))/vec2(4.0,3.0);
      vec2 earthUvSand=(vec2(2.0,1.0)+clamp(fract(earthUv*0.68),vec2(0.018),vec2(0.982)))/vec2(4.0,3.0);
      vec2 earthUvRock=(vec2(3.0,1.0)+clamp(fract(earthUv*0.82),vec2(0.018),vec2(0.982)))/vec2(4.0,3.0);
      vec2 earthUvTerraced=(vec2(0.0,2.0)+clamp(fract(earthUv*0.76),vec2(0.018),vec2(0.982)))/vec2(4.0,3.0);
      vec2 earthUvWet=(vec2(3.0,2.0)+clamp(fract(earthUv*0.70),vec2(0.018),vec2(0.982)))/vec2(4.0,3.0);
      vec2 earthUvUrban=(vec2(1.0,2.0)+clamp(fract(earthUv*0.92),vec2(0.018),vec2(0.982)))/vec2(4.0,3.0);
      vec2 earthUvSnow=(vec2(2.0,2.0)+clamp(fract(earthUv*0.12),vec2(0.018),vec2(0.982)))/vec2(4.0,3.0);
      vec3 earthGrass=texture2D(uEarthTerrainAtlas,earthUvGrass).rgb;
      vec3 earthForest=texture2D(uEarthTerrainAtlas,earthUvForest).rgb*vec3(0.88,0.96,0.82);
      vec3 earthForestStony=texture2D(uEarthTerrainAtlas,earthUvForestStony).rgb;
      vec3 earthDry=texture2D(uEarthTerrainAtlas,earthUvDry).rgb;
      vec3 earthFarm=texture2D(uEarthTerrainAtlas,earthUvFarm).rgb;
      vec3 earthSoil=texture2D(uEarthTerrainAtlas,earthUvSoil).rgb;
      vec3 earthSand=texture2D(uEarthTerrainAtlas,earthUvSand).rgb;
      vec3 earthRock=texture2D(uEarthTerrainAtlas,earthUvRock).rgb;
      vec3 earthWet=texture2D(uEarthTerrainAtlas,earthUvWet).rgb;
      vec3 earthUrban=texture2D(uEarthTerrainAtlas,earthUvUrban).rgb*vec3(0.92,0.94,0.94);
      vec3 earthSnow=texture2D(uEarthTerrainAtlas,earthUvSnow).rgb;
      vec3 earthTerraced=texture2D(uEarthTerrainAtlas,earthUvTerraced).rgb;
      vec4 earthCover=texture2D(uEarthLandcoverMask,vEarthCoverUv)*uEarthHasLandcover;
      vec4 earthCover2=texture2D(uEarthLandcoverMask2,vEarthCoverUv)*uEarthHasLandcover2;
      float earthForestWeight=smoothstep(0.06,0.94,earthCover.r);
      float earthGrassWeight=smoothstep(0.06,0.94,earthCover.g);
      float earthCropWeight=smoothstep(0.06,0.94,earthCover.b);
      float earthBuiltWeight=smoothstep(0.06,0.94,earthCover.a);
      float earthBareWeight=smoothstep(0.06,0.94,earthCover2.r);
      float earthWetWeight=smoothstep(0.06,0.94,earthCover2.g);
      float earthSnowWeight=smoothstep(0.06,0.94,earthCover2.b);
      float earthWaterWeight=smoothstep(0.06,0.94,earthCover2.a);
      float earthSlope=1.0-abs(normalize(vEarthTerrainNormal).y);
      float earthRockMix=smoothstep(0.22,0.72,earthSlope);
      float earthTerraceWeight=smoothstep(0.075,0.18,earthSlope)*(1.0-smoothstep(0.38,0.58,earthSlope));
      earthForest=mix(earthForest,earthForestStony,earthRockMix*0.46);
      float fieldSeason=0.32+0.24*(0.5+0.5*sin(vEarthTerrainPosition.x*0.0021+vEarthTerrainPosition.z*0.0017));
      vec3 earthCrop=mix(earthFarm,earthDry,fieldSeason);
      vec3 earthSurface=earthGrass;
      earthSurface=mix(earthSurface,earthForest,earthForestWeight*0.94);
      earthSurface=mix(earthSurface,earthTerraced,earthTerraceWeight*(1.0-earthForestWeight)*(1.0-earthRockMix)*0.34);
      earthSurface=mix(earthSurface,earthCrop,earthCropWeight*0.94);
      earthSurface=mix(earthSurface,earthUrban,earthBuiltWeight*0.90);
      earthSurface=mix(earthSurface,earthSoil,earthBareWeight*0.88);
      earthSurface=mix(earthSurface,earthWet,earthWetWeight*0.84);
      earthSurface=mix(earthSurface,earthSnow,earthSnowWeight*0.94);
      earthSurface=mix(earthSurface,earthWet,earthWaterWeight*0.28);
      earthSurface=mix(earthSurface,earthSand,earthBareWeight*(1.0-earthRockMix)*0.18);
      earthSurface=mix(earthSurface,earthRock,earthRockMix*max(0.25,earthBareWeight));
      vec3 fallbackGround=mix(earthGrass,earthForest,0.22);
      fallbackGround=mix(fallbackGround,earthRock,earthRockMix*0.72);
      float coverAmount=clamp(dot(earthCover,vec4(1.0))+dot(earthCover2,vec4(1.0)),0.0,1.0);
      float coverConfidence=smoothstep(0.025,0.30,coverAmount);
      earthSurface=mix(fallbackGround,earthSurface,coverConfidence);
      earthSurface=clamp(earthSurface,vec3(0.065),vec3(0.96));
      earthSurface*=vec3(0.98,0.99,0.96);
      gl_FragColor.rgb=mix(gl_FragColor.rgb,earthSurface,uEarthTerrainStrength);
      #include <dithering_fragment>`);
    activeShader=shader;
  };
  material.customProgramCacheKey=()=>((previousKey?previousKey():"")+"|earth-worldcover-atlas-mobile-v6");
  material.userData=material.userData||{};
  const makeLandcoverTexture=(data,size)=>{
    const texture=new THREE.DataTexture(data,size,size,THREE.RGBAFormat,THREE.UnsignedByteType);
    texture.wrapS=THREE.ClampToEdgeWrapping;texture.wrapT=THREE.ClampToEdgeWrapping;
    texture.magFilter=THREE.LinearFilter;texture.minFilter=THREE.LinearFilter;
    texture.generateMipmaps=false;texture.colorSpace=THREE.NoColorSpace;texture.flipY=false;texture.needsUpdate=true;
    return texture;
  };
  material.userData.setEarthLandcoverMask=(data,size,data2=null)=>{
    if(!data||data.length!==size*size*4)return;
    const next=makeLandcoverTexture(data,size);
    const next2=data2?.length===size*size*4?makeLandcoverTexture(data2,size):null;
    landcoverTexture?.dispose();landcoverTexture2?.dispose();
    landcoverTexture=next;landcoverTexture2=next2;
    if(activeShader?.uniforms?.uEarthLandcoverMask)activeShader.uniforms.uEarthLandcoverMask.value=next;
    if(activeShader?.uniforms?.uEarthLandcoverMask2)activeShader.uniforms.uEarthLandcoverMask2.value=next2||next;
    if(activeShader?.uniforms?.uEarthHasLandcover)activeShader.uniforms.uEarthHasLandcover.value=1;
    if(activeShader?.uniforms?.uEarthHasLandcover2)activeShader.uniforms.uEarthHasLandcover2.value=next2?1:0;
    material.userData.earthLandcoverMask=next;
    material.userData.earthLandcoverMask2=next2;
  };
  material.userData.earthTerrainRadius=maskRadius;
  return material;
}
export function setTerrainLandcoverMask(material,data,size,data2=null){
  material?.userData?.setEarthLandcoverMask?.(data,size,data2);
}
