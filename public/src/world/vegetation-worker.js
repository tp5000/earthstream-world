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
  const {pixels,width,height,radius,seed=7321,maxTrees=3600,maxGrass=5200}=event.data;
  const trees=[],grasses=[];
  let treePixels=0,shrubPixels=0,grassPixels=0;
  // Two RGBA masks preserve eight ESA WorldCover classes without
  // sending satellite imagery into the renderer as a stretched ground texture.
  const surfaceSize=256,surfaceCounts=new Uint16Array(surfaceSize*surfaceSize*8);
  const surfaceSamples=new Uint8Array(surfaceSize*surfaceSize);
  const addSurface=(x,y,forest,grass,crop,built,bare,wet,snow,water)=>{
    const mx=Math.min(surfaceSize-1,Math.floor(x*surfaceSize/width));
    const my=Math.min(surfaceSize-1,Math.floor(y*surfaceSize/height));
    const cell=my*surfaceSize+mx,offset=cell*8;
    const values=[forest,grass,crop,built,bare,wet,snow,water];
    for(let channel=0;channel<8;channel++)surfaceCounts[offset+channel]+=Math.round(values[channel]*255);
    surfaceSamples[cell]++;
  };
  // ESA WorldCover palette: tree, shrub, grass, crop, built-up, bare,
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
    let forest=0,grass=0,crop=0,built=0,bare=0,wet=0,snow=0,water=0;
    if(isTree||isMangrove)forest=1;
    else if(isShrub){forest=.72;grass=.28;}
    else if(isGrass)grass=1;
    else if(isCrop)crop=1;
    else if(isBuilt)built=1;
    else if(isSnow)snow=1;
    else if(isBare)bare=1;
    else if(isWetland){wet=1;forest=.12;}
    else if(isWater)water=1;
    else if(isMoss){forest=.34;grass=.66;}
    addSurface(x,y,forest,grass,crop,built,bare,wet,snow,water);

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
      // Cropland uses dry field colour, but its random ornamental grass density stays low.
      if(seedValue>(isGrass ? .28 : .035))continue;
      grassPixels++;
      grasses.push({x:worldX+(hash(x,y,seed+41)-.5)*1.2,z:worldZ+(hash(x,y,seed+43)-.5)*1.2,scale:.65+hash(x,y,seed+47)*.75});
    }
  }
  const surfaceMask=new Uint8Array(surfaceSize*surfaceSize*4);
  const surfaceMask2=new Uint8Array(surfaceSize*surfaceSize*4);
  for(let cell=0;cell<surfaceSamples.length;cell++){
    const samples=surfaceSamples[cell];if(!samples)continue;
    const from=cell*8,to=cell*4;
    for(let channel=0;channel<4;channel++){
      surfaceMask[to+channel]=Math.min(255,Math.round(surfaceCounts[from+channel]/samples));
      surfaceMask2[to+channel]=Math.min(255,Math.round(surfaceCounts[from+channel+4]/samples));
    }
  }
  self.postMessage({
    trees:capEvenly(trees,maxTrees),
    grasses:capEvenly(grasses,maxGrass),
    surfaceMask,surfaceMask2,surfaceMaskSize:surfaceSize,
    treePixels,shrubPixels,grassPixels
  },[surfaceMask.buffer,surfaceMask2.buffer]);
};
