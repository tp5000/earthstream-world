import * as THREE from "three";

const LOW_POWER_TEXTURE_DEVICE=(()=>{
  const coarse=typeof matchMedia==="function"&&matchMedia("(pointer: coarse)").matches;
  const memory=typeof navigator!=="undefined"?Number(navigator.deviceMemory)||0:0;
  const threads=typeof navigator!=="undefined"?Number(navigator.hardwareConcurrency)||0:0;
  const saveData=typeof navigator!=="undefined"&&!!navigator.connection?.saveData;
  return coarse||(memory>0&&memory<=8)||(threads>0&&threads<=8)||saveData;
})();
const POLYHAVEN_TEXTURE_RESOLUTION=LOW_POWER_TEXTURE_DEVICE?"1k":"2k";
const PH="https://dl.polyhaven.org/file/ph-assets/Textures/jpg/"+POLYHAVEN_TEXTURE_RESOLUTION+"/";
const phDiffuse=id=>PH+id+"/"+id+"_diff_"+POLYHAVEN_TEXTURE_RESOLUTION+".jpg";
const phNormal=id=>PH+id+"/"+id+"_nor_gl_"+POLYHAVEN_TEXTURE_RESOLUTION+".jpg";
const phRough=id=>PH+id+"/"+id+"_rough_"+POLYHAVEN_TEXTURE_RESOLUTION+".jpg";
const TERRAIN_TEXTURE_RESOLUTION=POLYHAVEN_TEXTURE_RESOLUTION;
const TERRAIN_ATLAS_TILE_SIZE=LOW_POWER_TEXTURE_DEVICE?1024:2048;
const phTerrainDiffuse=id=>{
  // Mobile uses the native Poly Haven 1K asset to stay within phone GPU memory.
  // Desktop keeps the original native 2K source files.
  const resolution=TERRAIN_TEXTURE_RESOLUTION;
  return "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/"+resolution+"/"+id+"/"+id+"_diff_"+resolution+".jpg";
};
const FILES={
  // Poly Haven CC0 terrain surfaces: 1K on phones/low-power devices, 2K otherwise.
  asphalt:phDiffuse("asphalt_01"),
  asphaltNormal:phNormal("asphalt_01"),
  asphaltRoughness:phRough("asphalt_01"),
  bark:phDiffuse("bark_brown_01"),
  path:phDiffuse("gravel_ground_01"),
  terrainRainforest:phTerrainDiffuse("brown_mud_leaves_01"),
  terrainTemperateForest:phTerrainDiffuse("forrest_ground_01"),
  terrainBorealForest:phTerrainDiffuse("forrest_ground_03"),
  terrainMeadow:phTerrainDiffuse("leafy_grass"),
  terrainSavanna:phTerrainDiffuse("withered_grass"),
  terrainDesert:phTerrainDiffuse("sand_01"),
  terrainAlpine:phTerrainDiffuse("rock_ground"),
  terrainSnow:phTerrainDiffuse("snow_01"),
  terrainWetland:phTerrainDiffuse("damp_sand"),
  terrainFarmland:phTerrainDiffuse("farm_furrows"),
  terrainUrban:phTerrainDiffuse("concrete_pavement"),
  terrainCoast:phTerrainDiffuse("sand_02"),
  terrainSteppe:phTerrainDiffuse("dirt"),
  terrainTundra:phTerrainDiffuse("rocks_ground_02"),
  terrainScrub:phTerrainDiffuse("forest_ground_04"),
  terrainScree:phTerrainDiffuse("rocks_ground_05"),
  // Road and path surfaces follow OpenStreetMap surface/tracktype tags.
  roadGravel:phTerrainDiffuse("gravel_ground_01"),
  roadDirt:phTerrainDiffuse("dirt"),
  roadSand:phTerrainDiffuse("sand_01"),
  roadStone:phTerrainDiffuse("concrete_rock_path"),
  roadConcrete:phTerrainDiffuse("concrete_pavement_02"),
  roadPaving:phTerrainDiffuse("pavement_02"),
  roadWood:phTerrainDiffuse("wood_planks"),
  roadMud:phTerrainDiffuse("damp_sand"),
  roadSnow:phTerrainDiffuse("snow_01")
};
let textures={};

const buildingMaterialDefinitions={
  // Real 2K Poly Haven CC0 PBR maps. All are served directly from the source files.
  roofClay:{map:phDiffuse("roof_tiles"),normal:phNormal("roof_tiles"),roughness:.9,repeat:1.8},
  roofAsphalt:{map:phDiffuse("grey_roof_01"),normal:phNormal("grey_roof_01"),roughness:.9,repeat:2.1},
  roofSlate:{map:phDiffuse("roof_slates_03"),normal:phNormal("roof_slates_03"),roughness:.96,repeat:1.9},
  roofThatch:{map:phDiffuse("roof_07"),normal:phNormal("roof_07"),roughness:1,repeat:1.45},
  roofGreen:{map:phDiffuse("leafy_grass"),normal:phNormal("leafy_grass"),roughness:1,repeat:1.2},
  roofConcrete:{map:phDiffuse("concrete_pavement"),normal:phNormal("concrete_pavement"),roughness:.94,repeat:1.35},
  roofMetal:{map:phDiffuse("corrugated_iron"),normal:phNormal("corrugated_iron"),roughness:.68,metalness:.22,repeat:1.65},
  roofGlass:{color:0xa9c8d6,roughness:.16,metalness:.2,transparent:true,opacity:.78,depthWrite:false},
  roofSolar:{map:phDiffuse("metal_plate_02"),normal:phNormal("metal_plate_02"),roughness:.5,metalness:.2,repeat:1.35},
  roofGravel:{map:phDiffuse("gravel_ground_01"),normal:phNormal("gravel_ground_01"),roughness:1,repeat:1.5},
  roofMembrane:{color:0xe9e6dc,roughness:.72,metalness:.04},
  facadeGlass:{color:0x8fb2c1,roughness:.17,metalness:.2,transparent:true,opacity:.76,depthWrite:false},
  facadeBrick:{map:phDiffuse("brick_wall_02"),normal:phNormal("brick_wall_02"),roughness:.94,repeat:1.8},
  facadeConcrete:{map:phDiffuse("concrete_wall_001"),normal:phNormal("concrete_wall_001"),roughness:.96,repeat:1.8},
  facadeStucco:{map:phDiffuse("plastered_wall_02"),normal:phNormal("plastered_wall_02"),roughness:.94,repeat:1.7},
  facadeMetal:{map:phDiffuse("metal_plate_02"),normal:phNormal("metal_plate_02"),roughness:.55,metalness:.28,repeat:1.8},
  facadeStone:{map:phDiffuse("stone_wall_04"),normal:phNormal("stone_wall_04"),roughness:1,repeat:1.25},
  facadeWood:{map:phDiffuse("wood_planks"),normal:phNormal("wood_planks"),roughness:.9,repeat:1.65},
  facadeRetail:{map:phDiffuse("plastered_wall_02"),normal:phNormal("plastered_wall_02"),roughness:.82,repeat:1.8},
  facadeLouver:{map:phDiffuse("corrugated_iron"),normal:phNormal("corrugated_iron"),roughness:.82,metalness:.16,repeat:1.9},
  facadeMembrane:{color:0xe2e0d6,roughness:.76}
};
const buildingMaterialCache=new Map();
const buildingTextureCache=new Map();
const buildingTextureQueue=[];
const buildingImageLoader=new THREE.ImageLoader();
buildingImageLoader.setCrossOrigin("anonymous");
let activeBuildingTextureLoads=0;
const maxBuildingTextureLoads=LOW_POWER_TEXTURE_DEVICE?2:4;
function pumpBuildingTextureQueue(){
  while(activeBuildingTextureLoads<maxBuildingTextureLoads&&buildingTextureQueue.length){
    const request=buildingTextureQueue.shift();activeBuildingTextureLoads++;
    buildingImageLoader.load(request.url,image=>{
      const width=image?.naturalWidth||image?.width||0,height=image?.naturalHeight||image?.height||0;
      if(width<1||height<1){request.texture.userData.loadError="Empty image response";activeBuildingTextureLoads--;pumpBuildingTextureQueue();return;}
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

let surfaceLoadTask=null;
export function loadSurfaceTextures(renderer,onTerrainReady=()=>{}){
  if(surfaceLoadTask)return surfaceLoadTask;
  surfaceLoadTask=(async()=>{
    const loader=new THREE.TextureLoader();
    loader.setCrossOrigin("anonymous");
    const lowPower=LOW_POWER_TEXTURE_DEVICE;
    const maxAnisotropy=Math.min(renderer?.capabilities?.getMaxAnisotropy?.()||2,lowPower?2:8);
    const terrainTiles=[
      ["terrainRainforest","#4f5542"],["terrainTemperateForest","#615746"],
      ["terrainBorealForest","#625b4a"],["terrainMeadow","#71845a"],
      ["terrainSavanna","#97845c"],["terrainDesert","#c7ad7b"],
      ["terrainAlpine","#77736a"],["terrainSnow","#d6d9d8"],
      ["terrainWetland","#756b58"],["terrainFarmland","#8b704e"],
      ["terrainUrban","#777b7a"],["terrainCoast","#b5a17d"],
      ["terrainSteppe","#8b8069"],["terrainTundra","#77766f"],
      ["terrainScrub","#81765e"],["terrainScree","#77736b"]
    ];
    const infrastructureTextureNames=new Set([
      "asphalt","asphaltNormal","asphaltRoughness","path",
      "roadGravel","roadDirt","roadSand","roadStone","roadConcrete",
      "roadPaving","roadWood","roadMud","roadSnow"
    ]);
    const infrastructureTextureEntries=Object.entries(FILES)
      .filter(([name])=>infrastructureTextureNames.has(name));
    const loadGroup=async(entries)=>{
      const results=[];let cursor=0;
      const loadOne=([name,url])=>new Promise(resolve=>{
        let settled=false,timeout=0;
        const finish=value=>{
          if(settled){value?.dispose?.();return;}
          settled=true;clearTimeout(timeout);resolve([name,value]);
        };
        timeout=setTimeout(()=>{
          console.warn("Surface texture timed out:",name);
          finish(null);
        },lowPower?14000:18000);
        loader.load(url,texture=>{
          const imageWidth=texture.image?.naturalWidth||texture.image?.width||0;
          const imageHeight=texture.image?.naturalHeight||texture.image?.height||0;
          if(imageWidth<1||imageHeight<1){finish(null);return;}
          texture.colorSpace=(name.endsWith("Normal")||name.endsWith("Roughness"))?THREE.NoColorSpace:THREE.SRGBColorSpace;
          texture.wrapS=THREE.RepeatWrapping;texture.wrapT=THREE.RepeatWrapping;
          texture.magFilter=THREE.LinearFilter;texture.minFilter=THREE.LinearMipmapLinearFilter;
          texture.generateMipmaps=true;texture.anisotropy=maxAnisotropy;
          texture.userData.earthstreamShared=true;texture.userData.earthstreamSource=name;
          texture.needsUpdate=true;
          const width=texture.image?.naturalWidth||texture.image?.width||0;
          const height=texture.image?.naturalHeight||texture.image?.height||0;
          console.info("Poly Haven surface texture loaded:",name,width+"x"+height);
          finish(texture);
        },undefined,error=>{
          console.warn("Surface texture unavailable:",name,error?.message||error);
          finish(null);
        });
      });
      const worker=async()=>{
        while(cursor<entries.length){
          const item=entries[cursor++];
          results.push(await loadOne(item));
        }
      };
      await Promise.all(Array.from({length:lowPower?3:6},worker));
      return Object.fromEntries(results);
    };
    const makeAtlas=(tiles,group)=>{
      const tileSize=TERRAIN_ATLAS_TILE_SIZE,columns=2,rows=2;
      const canvas=document.createElement("canvas");
      canvas.width=tileSize*columns;canvas.height=tileSize*rows;
      const context=canvas.getContext("2d",{alpha:false});
      if(!context)throw new Error("Could not create terrain texture atlas "+group);
      context.imageSmoothingEnabled=false;
      let realTextureTiles=0;
      tiles.forEach(([name,fallback],index)=>{
        const x=(index%columns)*tileSize,y=Math.floor(index/columns)*tileSize;
        context.fillStyle=fallback;context.fillRect(x,y,tileSize,tileSize);
        const source=textures[name]?.image||textures.terrainMeadow?.image||
          textures.terrainSteppe?.image||textures.terrainAlpine?.image;
        if(!source)return;
        const width=source.naturalWidth||source.width,height=source.naturalHeight||source.height;
        if(width!==tileSize||height!==tileSize){
          console.warn("Terrain atlas rejected a non-native Poly Haven texture size:",name,width+"x"+height);
          return;
        }
        try{context.drawImage(source,x,y);realTextureTiles++;}
        catch(error){console.warn("Terrain atlas fallback:",name,error?.message||error);}
      });
      // Never label a solid-colour fallback canvas as a real texture atlas.
      if(realTextureTiles===0){
        console.error("No real Poly Haven image was available for terrain atlas:",group);
        return null;
      }
      const atlas=new THREE.CanvasTexture(canvas);
      atlas.colorSpace=THREE.SRGBColorSpace;
      atlas.wrapS=THREE.ClampToEdgeWrapping;atlas.wrapT=THREE.ClampToEdgeWrapping;
      atlas.flipY=false;atlas.magFilter=THREE.LinearFilter;
      atlas.minFilter=THREE.LinearMipmapLinearFilter;
      atlas.generateMipmaps=true;atlas.anisotropy=maxAnisotropy;atlas.needsUpdate=true;
      atlas.userData.earthstreamShared=true;atlas.userData.earthstreamAtlas="terrain-"+group;
      return atlas;
    };
    const rebuildTerrainAtlases=stage=>{
      const previous=textures.terrainAtlases||[];
      const next=[];
      for(let group=0;group<4;group++)next.push(makeAtlas(terrainTiles.slice(group*4,group*4+4),group));
      // All four native-resolution atlases must contain actual downloaded images.
      // Keep any previous working set instead of replacing it with blank colour swatches.
      if(next.some(atlas=>!atlas)){
        for(const atlas of next)atlas?.dispose();
        console.error("Terrain textures are not ready; retaining the last valid materials.");
        return;
      }
      textures.terrainAtlases=next;
      try{onTerrainReady({stage,loaded:terrainTiles.filter(([name])=>!!textures[name]?.image).length,total:terrainTiles.length,roadsReady:!!textures.asphalt?.image,infrastructureReady:!!textures.path?.image&&!!textures.roadGravel?.image&&!!textures.asphalt?.image});}
      catch(error){console.warn("Terrain texture refresh callback failed:",error?.message||error);}
      for(const atlas of previous)atlas?.dispose();
    };

    // One genuine Poly Haven ground image is enough to ensure terrain is
    // textured immediately. Mobile loads 1K; desktop retains native 2K.
    // Other biome images replace the temporary ground atlases progressively.
    // Load asphalt, paths and every mapped road surface alongside the first
    // terrain image. Infrastructure must never wait for the full biome atlas.
    const [first,infrastructureTextures]=await Promise.all([
      loadGroup([["terrainMeadow",FILES.terrainMeadow]]),
      loadGroup(infrastructureTextureEntries)
    ]);
    Object.assign(textures,first,infrastructureTextures);
    // Several OSM path surfaces share the same real gravel source. Keep a
    // genuine diffuse map available if one duplicate request fails.
    if(!textures.roadGravel?.image&&textures.path?.image)textures.roadGravel=textures.path;
    if(!textures.path?.image&&textures.roadGravel?.image)textures.path=textures.roadGravel;
    // A failed individual ground download must not silently turn a whole
    // road/path class into an untextured colour surface. Reuse the genuine
    // gravel diffuse map as a visible fallback and report the missing source.
    const groundFallback=textures.roadGravel?.image?textures.roadGravel:textures.path;
    const missingInfrastructureTextures=[];
    for(const name of infrastructureTextureNames){
      if(["asphaltNormal","asphaltRoughness"].includes(name))continue;
      if(!textures[name]?.image){
        missingInfrastructureTextures.push(name);
        if(name!=="asphalt"&&groundFallback?.image)textures[name]=groundFallback;
      }
    }
    if(missingInfrastructureTextures.length){
      console.warn("EarthStream road/path texture fallback used for:",missingInfrastructureTextures.join(", "));
    }
    textures.rock=textures.roadStone||textures.roadGravel||textures.path||null;
    rebuildTerrainAtlases("first-native-ground-and-infrastructure");

    const remainingTerrain=terrainTiles.filter(([name])=>name!=="terrainMeadow")
      .map(([name])=>[name,FILES[name]]);
    const terrainEntries=await loadGroup(remainingTerrain);
    Object.assign(textures,terrainEntries);
    rebuildTerrainAtlases("biome-2k");

    // All 16 original 2K source maps have now been packed without downsampling.
    // Release temporary terrain image objects after the final atlas is ready.
    for(const [name] of terrainTiles){textures[name]?.dispose();delete textures[name];}

    // Non-terrain PBR assets are deliberately lower priority than the ground.
    const terrainNames=new Set(terrainTiles.map(([name])=>name));
    const supportingEntries=Object.entries(FILES).filter(([name])=>
      !terrainNames.has(name)&&!infrastructureTextureNames.has(name)
    );
    const supportingTextures=await loadGroup(supportingEntries);
    Object.assign(textures,supportingTextures);
    textures.rock=textures.roadStone||textures.roadGravel||textures.path||null;
    return textures;
  })().catch(error=>{
    surfaceLoadTask=null;
    throw error;
  });
  return surfaceLoadTask;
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

export function applyTerrainSurfaces(material,{repeat=.065,strength=1,maskRadius=1600,worldBase=0,latitude=0}={}){
  const atlases=textures.terrainAtlases;
  if(!Array.isArray(atlases)||atlases.length!==4||atlases.some(atlas=>!atlas)){
    // Never leave the first terrain mesh pure white while texture assets load.
    material.color.set(0x71815e);
    return material;
  }
  let landcoverTexture=null,satelliteTexture=null,activeShader=null;
  const previousCompile=material.onBeforeCompile;
  const previousKey=material.customProgramCacheKey?.bind(material);
  const newline=String.fromCharCode(10);
  material.onBeforeCompile=(shader,renderer)=>{
    previousCompile?.call(material,shader,renderer);
    shader.uniforms.uEarthTerrainAtlas0={value:atlases[0]};
    shader.uniforms.uEarthTerrainAtlas1={value:atlases[1]};
    shader.uniforms.uEarthTerrainAtlas2={value:atlases[2]};
    shader.uniforms.uEarthTerrainAtlas3={value:atlases[3]};
    shader.uniforms.uEarthLandcoverMask={value:landcoverTexture||atlases[0]};
    shader.uniforms.uEarthHasLandcover={value:landcoverTexture?1:0};
    shader.uniforms.uEarthSatelliteImage={value:satelliteTexture||atlases[0]};
    shader.uniforms.uEarthHasSatellite={value:satelliteTexture?1:0};
    shader.uniforms.uEarthTerrainRepeat={value:repeat};
    shader.uniforms.uEarthTerrainStrength={value:strength};
    shader.uniforms.uEarthCoverRadius={value:maskRadius};
    shader.uniforms.uEarthTerrainWorldBase={value:worldBase};
    shader.uniforms.uEarthTerrainLatitude={value:latitude};
    shader.vertexShader=shader.vertexShader.replace("#include <common>",
      "#include <common>"+newline+
      "varying vec3 vEarthTerrainPosition;"+newline+
      "varying vec3 vEarthTerrainNormal;"+newline+
      "varying vec2 vEarthCoverUv;"+newline+
      "uniform float uEarthCoverRadius;");
    shader.vertexShader=shader.vertexShader.replace("#include <project_vertex>",
      "#include <project_vertex>"+newline+
      "vEarthTerrainPosition=(modelMatrix*vec4(transformed,1.0)).xyz;"+newline+
      "vEarthTerrainNormal=normalize(mat3(modelMatrix)*objectNormal);"+newline+
      "vEarthCoverUv=vec2(position.x/(2.0*uEarthCoverRadius)+0.5,0.5-position.z/(2.0*uEarthCoverRadius));");
    shader.fragmentShader=shader.fragmentShader.replace("#include <common>",[
      "#include <common>",
      "varying vec3 vEarthTerrainPosition;",
      "varying vec3 vEarthTerrainNormal;",
      "varying vec2 vEarthCoverUv;",
      "uniform sampler2D uEarthTerrainAtlas0;",
      "uniform sampler2D uEarthTerrainAtlas1;",
      "uniform sampler2D uEarthTerrainAtlas2;",
      "uniform sampler2D uEarthTerrainAtlas3;",
      "uniform sampler2D uEarthLandcoverMask;",
      "uniform float uEarthHasLandcover;",
      "uniform sampler2D uEarthSatelliteImage;",
      "uniform float uEarthHasSatellite;",
      "uniform float uEarthTerrainRepeat;",
      "uniform float uEarthTerrainStrength;",
      "uniform float uEarthTerrainWorldBase;",
      "uniform float uEarthTerrainLatitude;",
      "vec3 earthAtlasSample(vec2 uv,float tile){",
      "  float group=floor(tile/4.0);",
      "  float localTile=mod(tile,4.0);",
      "  vec2 cell=vec2(mod(localTile,2.0),floor(localTile/2.0));",
      "  vec2 localUv=clamp(fract(uv),vec2(0.035),vec2(0.965));",
      "  vec2 atlasUv=(cell+localUv)/2.0;",
      "  if(group<0.5) return texture2D(uEarthTerrainAtlas0,atlasUv).rgb;",
      "  if(group<1.5) return texture2D(uEarthTerrainAtlas1,atlasUv).rgb;",
      "  if(group<2.5) return texture2D(uEarthTerrainAtlas2,atlasUv).rgb;",
      "  return texture2D(uEarthTerrainAtlas3,atlasUv).rgb;",
      "}",
      "float earthHash(vec2 p){",
      "  vec3 q=fract(vec3(p.xyx)*0.1031);",
      "  q+=dot(q,q.yzx+33.33);",
      "  return fract((q.x+q.y)*q.z);",
      "}",
      "float earthNoise(vec2 p){",
      "  vec2 i=floor(p),f=fract(p);",
      "  f=f*f*(3.0-2.0*f);",
      "  float a=earthHash(i);",
      "  float b=earthHash(i+vec2(1.0,0.0));",
      "  float c=earthHash(i+vec2(0.0,1.0));",
      "  float d=earthHash(i+vec2(1.0,1.0));",
      "  return mix(mix(a,b,f.x),mix(c,d,f.x),f.y);",
      "}"
    ].join(newline));
    shader.fragmentShader=shader.fragmentShader.replace("#include <color_fragment>",[
      "#include <color_fragment>",
      "// The worker encodes one dominant material ID (0-15) in the mask red channel.",
      "float earthTile=3.0;",
      "if(uEarthHasLandcover>0.5){",
      "  float encoded=texture2D(uEarthLandcoverMask,vEarthCoverUv).r*255.0;",
      "  earthTile=clamp(floor(encoded/17.0+0.5),0.0,15.0);",
      "}else{",
      "  float absLatitude=abs(uEarthTerrainLatitude);",
      "  float altitude=vEarthTerrainPosition.y+uEarthTerrainWorldBase;",
      "  float snowLine=5800.0-max(0.0,absLatitude-15.0)*55.0;",
      "  if(absLatitude<23.5) earthTile=4.0;",
      "  else if(absLatitude>50.0) earthTile=2.0;",
      "  if(altitude>2600.0) earthTile=6.0;",
      "  if(altitude>snowLine) earthTile=7.0;",
      "}",
      "vec3 terrainNormal=normalize(vEarthTerrainNormal);",
      "float terrainSlope=1.0-abs(terrainNormal.y);",
      "vec2 topUv=vEarthTerrainPosition.xz*uEarthTerrainRepeat;",
      "vec3 terrainFine=earthAtlasSample(topUv,earthTile);\n      vec2 terrainMacroUv=topUv*0.47+vec2(13.71,29.23);\n      vec3 terrainMacro=earthAtlasSample(terrainMacroUv,earthTile);\n      vec3 terrainAlbedo=mix(terrainFine,terrainMacro,0.22);",
      "// Pay for a second projection only on steep slopes; this avoids stretched cliff textures.",
      "if(terrainSlope>0.18){",
      "  vec2 sidePosition=abs(terrainNormal.x)>abs(terrainNormal.z)?vEarthTerrainPosition.zy:vEarthTerrainPosition.xy;",
      "  vec3 sideAlbedo=earthAtlasSample(sidePosition*uEarthTerrainRepeat,earthTile);",
      "  terrainAlbedo=mix(terrainAlbedo,sideAlbedo,smoothstep(0.18,0.68,terrainSlope));",
      "}",
      "// Low-frequency world-space modulation suppresses obvious repeated-tile patterns.",
      "float macro=earthNoise(vEarthTerrainPosition.xz*0.0045);",
      "terrainAlbedo*=mix(0.94,1.06,macro);",
      "diffuseColor.rgb*=mix(vec3(1.0),terrainAlbedo,uEarthTerrainStrength);",
      "// Optional natural-colour Sentinel-2 imagery is blended only when a usable scene covers this chunk.",
      "if(uEarthHasSatellite>0.5){",
      "  vec4 satellitePixel=texture2D(uEarthSatelliteImage,vEarthCoverUv);",
      "  diffuseColor.rgb=mix(diffuseColor.rgb,satellitePixel.rgb,satellitePixel.a*0.82);",
      "}"
    ].join(newline));
    activeShader=shader;
  };
  material.customProgramCacheKey=()=>((previousKey?previousKey():"")+"|earth-biome-native-2k-anti-tiling-v3");
  material.userData=material.userData||{};
  const makeLandcoverTexture=(data,size)=>{
    const texture=new THREE.DataTexture(data,size,size,THREE.RGBAFormat,THREE.UnsignedByteType);
    texture.wrapS=THREE.ClampToEdgeWrapping;texture.wrapT=THREE.ClampToEdgeWrapping;
    texture.magFilter=THREE.NearestFilter;
    texture.minFilter=THREE.NearestFilter;
    texture.generateMipmaps=false;
    texture.colorSpace=THREE.NoColorSpace;
    texture.flipY=false;
    texture.needsUpdate=true;
    return texture;
  };
  material.userData.setEarthLandcoverMask=(data,size)=>{
    if(!data||data.length!==size*size*4)return;
    const next=makeLandcoverTexture(data,size);
    landcoverTexture?.dispose();
    landcoverTexture=next;
    if(activeShader?.uniforms?.uEarthLandcoverMask)activeShader.uniforms.uEarthLandcoverMask.value=next;
    if(activeShader?.uniforms?.uEarthHasLandcover)activeShader.uniforms.uEarthHasLandcover.value=1;
    material.userData.earthLandcoverMask=next;
  };
  material.userData.setEarthSatelliteImage=(data,size)=>{
    if(!data||data.length!==size*size*4)return;
    const next=new THREE.DataTexture(data,size,size,THREE.RGBAFormat,THREE.UnsignedByteType);
    next.wrapS=THREE.ClampToEdgeWrapping;next.wrapT=THREE.ClampToEdgeWrapping;
    next.magFilter=THREE.LinearFilter;next.minFilter=THREE.LinearMipmapLinearFilter;
    next.generateMipmaps=true;next.colorSpace=THREE.SRGBColorSpace;next.flipY=false;next.needsUpdate=true;
    satelliteTexture?.dispose();
    satelliteTexture=next;
    if(activeShader?.uniforms?.uEarthSatelliteImage)activeShader.uniforms.uEarthSatelliteImage.value=next;
    if(activeShader?.uniforms?.uEarthHasSatellite)activeShader.uniforms.uEarthHasSatellite.value=1;
    material.userData.earthSatelliteImage=next;
  };
  material.userData.earthTerrainRadius=maskRadius;
  return material;
}
export function setTerrainLandcoverMask(material,data,size,data2=null){
  material?.userData?.setEarthLandcoverMask?.(data,size,data2);
}

export function setTerrainSatelliteImage(material,data,size=256){
  material?.userData?.setEarthSatelliteImage?.(data,size);
}
