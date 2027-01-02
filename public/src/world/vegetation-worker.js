function hash(x,y,seed){
  let v=(Math.imul(x+1,374761393)+Math.imul(y+7,668265263)+seed)>>>0;
  v=Math.imul(v^(v>>>13),1274126177);
  return ((v^(v>>>16))>>>0)/4294967295;
}
function colourNear(r,g,b,target,tolerance){
  const dr=r-target[0],dg=g-target[1],db=b-target[2];
  return dr*dr+dg*dg+db*db<=tolerance*tolerance;
}
function capEvenly(items,limit){
  if(items.length<=limit)return items;
  const stride=items.length/limit,filtered=[];
  for(let i=0;i<limit;i++)filtered.push(items[Math.floor(i*stride)]);
  return filtered;
}
self.onmessage=event=>{
  const {
    pixels,width,height,radius,seed=7321,maxTrees=3600,maxGrass=5200,
    latitude=0,elevationHeights=null,elevationWidth=0,elevationSegments=0,elevationRadius=radius
  }=event.data;
  const trees=[],grasses=[];
  let treePixels=0,shrubPixels=0,grassPixels=0;
  // A compact 16-bit histogram chooses one dominant material for each surface cell.
  // This removes the broad multi-biome averaging that produced the cartoony patches.
  const surfaceSize=256,surfaceCounts=new Uint16Array(surfaceSize*surfaceSize*16);
  const surfaceSamples=new Uint8Array(surfaceSize*surfaceSize);
  const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
  const sampleElevation=(x,y)=>{
    if(!elevationHeights||!elevationWidth||!elevationSegments||elevationHeights.length!==elevationWidth*elevationWidth)return NaN;
    const worldX=((x+.5)/width*2-1)*radius;
    const worldZ=(1-(y+.5)/height*2)*radius;
    const gx=clamp((worldX+elevationRadius)/(2*elevationRadius)*elevationSegments,0,elevationSegments);
    const gz=clamp((elevationRadius-worldZ)/(2*elevationRadius)*elevationSegments,0,elevationSegments);
    const x0=Math.min(elevationSegments-1,Math.floor(gx)),z0=Math.min(elevationSegments-1,Math.floor(gz));
    const fx=gx-x0,fz=gz-z0;
    const a=elevationHeights[z0*elevationWidth+x0],b=elevationHeights[z0*elevationWidth+x0+1];
    const c=elevationHeights[(z0+1)*elevationWidth+x0],d=elevationHeights[(z0+1)*elevationWidth+x0+1];
    return (a*(1-fx)+b*fx)*(1-fz)+(c*(1-fx)+d*fx)*fz;
  };
  const selectMaterial=(x,y,classes)=>{
    const altitude=sampleElevation(x,y),absLatitude=Math.abs(latitude);
    const tropical=absLatitude<23.5,subtropical=absLatitude<38;
    const boreal=absLatitude>=50,polar=absLatitude>=66;
    const alpineLimit=polar?850:boreal?1550:tropical?3400:subtropical?3600:2850;
    const highAlpine=Number.isFinite(altitude)&&altitude>alpineLimit;
    const hotAridBelt=absLatitude>=15&&absLatitude<=48;
    // Dry savanna/desert palettes belong mainly to warm lowlands. Higher
    // subtropical terrain (e.g. Himalayan foothills) uses meadow/scrub/steppe.
    const dryLowland=hotAridBelt&&Number.isFinite(altitude)&&altitude<900;
    const snowLine=5850-Math.max(0,absLatitude-15)*68;
    const {
      tree,mangrove,shrub,grass,crop,built,bare,wet,snow,water,moss
    }=classes;
    if(snow||(Number.isFinite(altitude)&&altitude>snowLine+350&&(grass||shrub)))return 7;
    if(water)return 11;
    if(wet||mangrove)return 8;
    if(tree){
      if(highAlpine)return altitude>snowLine?7:6;
      if(tropical)return 0;
      if(boreal||altitude>2150)return 2;
      return 1;
    }
    if(shrub){
      if(highAlpine)return 13;
      if(dryLowland)return 4;
      if(polar)return 13;
      return 14;
    }
    if(grass){
      if(highAlpine)return 13;
      if(polar)return 13;
      if(dryLowland)return 4;
      return 3;
    }
    if(crop)return 9;
    if(built)return 10;
    if(bare){
      if(highAlpine)return 15;
      if(dryLowland)return 5;
      return 12;
    }
    if(moss)return tropical?0:1;
    if(highAlpine)return 6;
    if(tropical)return 4;
    if(boreal)return 2;
    return 3;
  };
  const addSurface=(x,y,material)=>{
    const mx=Math.min(surfaceSize-1,Math.floor(x*surfaceSize/width));
    const my=Math.min(surfaceSize-1,Math.floor(y*surfaceSize/height));
    const cell=my*surfaceSize+mx,offset=cell*16;
    surfaceCounts[offset+material]++;
    surfaceSamples[cell]++;
  };
  // ESA WorldCover palette: tree, shrub, grass, crop, built, bare, snow,
  // water, wetland, mangrove and moss/lichen.
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=(y*width+x)*4,r=pixels[i],g=pixels[i+1],b=pixels[i+2],a=pixels[i+3];
    if(a<80)continue;
    const isTree=colourNear(r,g,b,[0,100,0],52);
    const isMangrove=colourNear(r,g,b,[0,207,117],60);
    const isShrub=!isTree&&!isMangrove&&colourNear(r,g,b,[255,187,34],44);
    const isGrass=!isTree&&!isMangrove&&!isShrub&&colourNear(r,g,b,[255,255,76],48);
    const isCrop=!isTree&&!isMangrove&&!isShrub&&!isGrass&&colourNear(r,g,b,[240,150,255],52);
    const isBuilt=!isTree&&!isMangrove&&!isShrub&&!isGrass&&!isCrop&&colourNear(r,g,b,[250,0,0],56);
    const isBare=!isTree&&!isMangrove&&!isShrub&&!isGrass&&!isCrop&&!isBuilt&&colourNear(r,g,b,[180,180,180],48);
    const isWater=colourNear(r,g,b,[0,100,200],58);
    const isWetland=!isWater&&colourNear(r,g,b,[0,150,160],58);
    const isMoss=colourNear(r,g,b,[250,230,160],54);
    const isSnow=colourNear(r,g,b,[240,240,240],40);
    const classes={
      tree:isTree,shrub:isShrub,grass:isGrass,crop:isCrop,built:isBuilt,
      bare:isBare,wet:isWetland,snow:isSnow,water:isWater,mangrove:isMangrove,moss:isMoss
    };
    addSurface(x,y,selectMaterial(x,y,classes));

    const seedValue=hash(x,y,seed);
    const worldX=((x+.5)/width*2-1)*radius;
    const worldZ=(1-(y+.5)/height*2)*radius;
    if(isTree||isMangrove||isShrub){
      const chance=isTree||isMangrove ? .46 : .18;
      if(seedValue<=chance){
        if(isTree||isMangrove)treePixels++;else shrubPixels++;
        const jitterX=(hash(x,y,seed+11)-.5)*1.4,jitterZ=(hash(x,y,seed+17)-.5)*1.4;
        const item={x:worldX+jitterX,z:worldZ+jitterZ,scale:isShrub ? .65+hash(x,y,seed+27)*.45 : .78+hash(x,y,seed+27)*.85};
        if(isShrub)item.kind="shrub";
        else item.species=hash(x,y,seed+31)>.52?"broadleaf":"conifer";
        trees.push(item);
      }
    }else if(isGrass||isCrop){
      // Keep the land-cover-driven grass density conservative on cropland.
      if(seedValue>(isGrass ? .28 : .035))continue;
      grassPixels++;
      grasses.push({x:worldX+(hash(x,y,seed+41)-.5)*1.2,z:worldZ+(hash(x,y,seed+43)-.5)*1.2,scale:.65+hash(x,y,seed+47)*.75});
    }
  }
  const surfaceMask=new Uint8Array(surfaceSize*surfaceSize*4);
  for(let cell=0;cell<surfaceSamples.length;cell++){
    let material=3,best=-1;
    const from=cell*16;
    for(let index=0;index<16;index++){
      const count=surfaceCounts[from+index];
      if(count>best){best=count;material=index;}
    }
    if(surfaceSamples[cell]===0){
      const fallbackAltitude=sampleElevation(
        Math.min(width-1,Math.floor((cell%surfaceSize+.5)*width/surfaceSize)),
        Math.min(height-1,Math.floor((Math.floor(cell/surfaceSize)+.5)*height/surfaceSize))
      );
      const absLatitude=Math.abs(latitude);
      const snowLine=5850-Math.max(0,absLatitude-15)*68;
      if(Number.isFinite(fallbackAltitude)&&fallbackAltitude>snowLine)material=7;
      else if(Number.isFinite(fallbackAltitude)&&fallbackAltitude>2600)material=6;
      else if(absLatitude<23.5)material=4;
      else if(absLatitude>50)material=2;
    }
    const to=cell*4;
    surfaceMask[to]=material*17;
    surfaceMask[to+1]=0;
    surfaceMask[to+2]=0;
    surfaceMask[to+3]=255;
  }
  self.postMessage({
    trees:capEvenly(trees,maxTrees),
    grasses:capEvenly(grasses,maxGrass),
    surfaceMask,surfaceMaskSize:surfaceSize,
    treePixels,shrubPixels,grassPixels
  },[surfaceMask.buffer]);
};