import {lonLatToTile,localToGeo} from "../core/geo.js?v=2";
const ZOOM=15,TILE_SIZE=256,ELEV_N=2**ZOOM;
const tileCache=new Map();

const COPERNICUS_BASE="/api/copernicus-dem";
const copernicusTiffCache=new Map();
let geotiffModuleTask=null;
async function getGeoTiffLibrary(){
  if(!geotiffModuleTask){
    geotiffModuleTask=import("https://cdn.jsdelivr.net/npm/geotiff@2.1.3/+esm")
      .then(module=>{
        const preferred=module.default||module;
        return typeof preferred.fromUrl==="function"?preferred:module;
      })
      .catch(error=>{geotiffModuleTask=null;throw error;});
  }
  return geotiffModuleTask;
}
function copernicusTileKey(lat,lon){
  const latDegree=Math.max(-90,Math.min(89,Math.floor(lat)));
  const lonDegree=Math.max(-180,Math.min(179,Math.floor(lon)));
  const ns=latDegree>=0?"N":"S",ew=lonDegree>=0?"E":"W";
  return ns+String(Math.abs(latDegree)).padStart(2,"0")+"_00_"+
    ew+String(Math.abs(lonDegree)).padStart(3,"0")+"_00";
}
async function getCopernicusTile(key){
  if(copernicusTiffCache.has(key)){
    const cached=copernicusTiffCache.get(key);
    copernicusTiffCache.delete(key);copernicusTiffCache.set(key,cached);
    return cached;
  }
  const task=(async()=>{
    const {fromUrl}=await getGeoTiffLibrary();
    if(typeof fromUrl!=="function")throw new Error("GeoTIFF reader is unavailable.");
    const url=COPERNICUS_BASE+"?tile="+encodeURIComponent(key);
    const tiff=await fromUrl(url);
    const image=await tiff.getImage();
    const bounds=image.getBoundingBox();
    if(!Array.isArray(bounds)||bounds.length!==4||bounds.some(value=>!Number.isFinite(value))){
      throw new Error("Copernicus DEM tile has invalid georeferencing.");
    }
    return {tiff,image,bounds,width:image.getWidth(),height:image.getHeight()};
  })();
  copernicusTiffCache.set(key,task);
  try{
    const tile=await task;
    while(copernicusTiffCache.size>6){
      const oldest=copernicusTiffCache.keys().next().value;
      copernicusTiffCache.delete(oldest);
    }
    return tile;
  }catch(error){
    copernicusTiffCache.delete(key);
    throw error;
  }
}
async function fillCopernicusHeights(origin,radius,segments,width,heights,onProgress){
  const groups=new Map();
  for(let row=0;row<width;row++){
    const z=radius-(row/segments)*radius*2;
    for(let col=0;col<width;col++){
      const x=(col/segments)*radius*2-radius,geo=localToGeo(x,z,origin);
      const key=copernicusTileKey(geo.lat,geo.lon);
      let list=groups.get(key);if(!list)groups.set(key,list=[]);
      list.push({index:row*width+col,lon:geo.lon,lat:geo.lat});
    }
  }
  let completed=0;
  for(const [key,points] of groups){
    onProgress("Reading Copernicus DEM GLO-30 "+(++completed)+"/"+groups.size+"…");
    const tile=await getCopernicusTile(key);
    const [west,south,east,north]=tile.bounds;
    const scaleX=tile.width/(east-west),scaleY=tile.height/(north-south);
    const mapped=points.map(point=>({
      ...point,
      px:(point.lon-west)*scaleX-.5,
      py:(north-point.lat)*scaleY-.5
    }));
    const left=Math.max(0,Math.floor(Math.min(...mapped.map(point=>point.px))-2));
    const top=Math.max(0,Math.floor(Math.min(...mapped.map(point=>point.py))-2));
    const right=Math.min(tile.width,Math.ceil(Math.max(...mapped.map(point=>point.px))+3));
    const bottom=Math.min(tile.height,Math.ceil(Math.max(...mapped.map(point=>point.py))+3));
    if(right<=left||bottom<=top)throw new Error("Copernicus DEM sampling window is empty.");
    const raster=await tile.image.readRasters({window:[left,top,right,bottom]});
    const band=Array.isArray(raster)?raster[0]:raster;
    const nodataRaw=tile.image.getGDALNoData?.();
    const nodata=nodataRaw===null||nodataRaw===undefined?NaN:Number(nodataRaw);
    const sample=(x,y)=>{
      let total=0,totalWeight=0;
      const cx=Math.floor(x),cy=Math.floor(y);
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        const px=cx+dx,py=cy+dy;
        if(px<left||px>=right||py<top||py>=bottom)continue;
        const value=Number(band[(py-top)*(right-left)+(px-left)]);
        if(!Number.isFinite(value)||value<-1000||value>10000||(Number.isFinite(nodata)&&value===nodata))continue;
        const weight=(dx===0?2:1)*(dy===0?2:1);
        total+=value*weight;totalWeight+=weight;
      }
      return totalWeight?total/totalWeight:NaN;
    };
    for(const point of mapped){
      const value=sample(point.px,point.py);
      if(!Number.isFinite(value))throw new Error("Copernicus DEM contains missing elevation samples in this area.");
      heights[point.index]=value;
    }
  }
  return {source:"Copernicus DEM GLO-30 · AWS COG"};
}

async function getTile(x,y){
  const n=2**ZOOM;x=((x%n)+n)%n;
  if(y<0||y>=n)throw new Error("Elevation tile outside coverage.");
  const key=x+","+y;if(tileCache.has(key))return tileCache.get(key);
  const task=(async()=>{
    const url="https://s3.amazonaws.com/elevation-tiles-prod/terrarium/"+ZOOM+"/"+x+"/"+y+".png";
    const response=await fetch(url,{signal:AbortSignal.timeout(25000)});
    if(!response.ok)throw new Error("Elevation tile request failed: "+response.status);
    const bitmap=await createImageBitmap(await response.blob(),{colorSpaceConversion:"none",premultiplyAlpha:"none"});
    const canvas=document.createElement("canvas");canvas.width=canvas.height=TILE_SIZE;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});ctx.drawImage(bitmap,0,0);bitmap.close();
    return ctx.getImageData(0,0,TILE_SIZE,TILE_SIZE).data;
  })();
  tileCache.set(key,task);
  try{const data=await task;tileCache.set(key,data);while(tileCache.size>36)tileCache.delete(tileCache.keys().next().value);return data;}
  catch(error){tileCache.delete(key);throw error;}
}
function pixelElevation(data,x,y){
  // ImageData is a discrete pixel grid: fractional Web-Mercator coordinates
  // must be floored before they are used as typed-array indices.
  const ix=Math.max(0,Math.min(255,Math.floor(x))),iy=Math.max(0,Math.min(255,Math.floor(y))),i=(iy*256+ix)*4;
  return data[i]*256+data[i+1]+data[i+2]/256-32768;
}
function averageElevation(globalX,globalY,tiles){
  // A compact 3x3 weighted footprint (~10–13 m at zoom 15) filters pixel
  // noise without washing out narrow ridges, gullies and hillside contours.
  const weights=[1,2,1];let total=0,totalWeight=0;
  const centerX=Math.floor(globalX),centerY=Math.floor(globalY);
  for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
    const px=centerX+dx,py=centerY+dy;
    const tileX=Math.floor(px/TILE_SIZE),tileY=Math.floor(py/TILE_SIZE);
    if(tileY<0||tileY>=ELEV_N)continue;
    const wrappedX=((tileX%ELEV_N)+ELEV_N)%ELEV_N;
    const data=tiles.get(wrappedX+","+tileY);if(!data)continue;
    const localX=((px%TILE_SIZE)+TILE_SIZE)%TILE_SIZE;
    const localY=((py%TILE_SIZE)+TILE_SIZE)%TILE_SIZE;
    const weight=weights[dx+1]*weights[dy+1];
    total+=pixelElevation(data,localX,localY)*weight;totalWeight+=weight;
  }
  return totalWeight?total/totalWeight:NaN;
}
export async function buildElevationGrid(origin,{radius=1600,segments=160,onProgress=()=>{}}={}){
  const width=segments+1,heights=new Float32Array(width*width);
  let elevationSource="Mapzen Terrain Tiles · Terrarium";
  try{
    await fillCopernicusHeights(origin,radius,segments,width,heights,onProgress);
    elevationSource="Copernicus DEM GLO-30 · AWS COG";
  }catch(error){
    console.info("Copernicus DEM unavailable; using Mapzen Terrarium fallback:",error?.message||error);
    const first=localToGeo(-radius,-radius,origin),last=localToGeo(radius,radius,origin);
    const tileA=lonLatToTile(first.lon,first.lat,ZOOM),tileB=lonLatToTile(last.lon,last.lat,ZOOM);
    let startX=tileA.x,endX=tileB.x;
    if(endX-startX>ELEV_N/2)endX-=ELEV_N;
    else if(startX-endX>ELEV_N/2)startX-=ELEV_N;
    const minX=Math.floor(Math.min(startX,endX))-1,maxX=Math.floor(Math.max(startX,endX))+1;
    const minY=Math.max(0,Math.floor(Math.min(tileA.y,tileB.y))-1);
    const maxY=Math.min(ELEV_N-1,Math.floor(Math.max(tileA.y,tileB.y))+1);
    const jobs=[];
    for(let ty=minY;ty<=maxY;ty++)for(let tx=minX;tx<=maxX;tx++)jobs.push({x:tx,y:ty});
    const tiles=new Map();
    for(let i=0;i<jobs.length;i+=4){
      const batch=jobs.slice(i,i+4);
      const values=await Promise.all(batch.map(async t=>({
        key:(((t.x%ELEV_N)+ELEV_N)%ELEV_N)+","+t.y,
        data:await getTile(t.x,t.y)
      })));
      for(const item of values)tiles.set(item.key,item.data);
      onProgress("Fallback elevation tiles "+Math.min(i+batch.length,jobs.length)+"/"+jobs.length+" loaded…");
    }
    for(let row=0;row<width;row++){
      const z=radius-(row/segments)*radius*2;
      for(let col=0;col<width;col++){
        const x=(col/segments)*radius*2-radius,geo=localToGeo(x,z,origin),t=lonLatToTile(geo.lon,geo.lat,ZOOM);
        let unwrappedTileX=t.x,rangeCentre=(minX+maxX)*.5;
        if(unwrappedTileX-rangeCentre>ELEV_N/2)unwrappedTileX-=ELEV_N;
        else if(rangeCentre-unwrappedTileX>ELEV_N/2)unwrappedTileX+=ELEV_N;
        const sampled=averageElevation(unwrappedTileX*TILE_SIZE,t.y*TILE_SIZE,tiles);
        if(!Number.isFinite(sampled))throw new Error("Elevation tile coverage gap.");
        heights[row*width+col]=sampled;
      }
    }
  }
  // Robust 5x5 DEM outlier filter. A local median tolerates steep planar
  // slopes; median absolute deviation prevents flattening genuinely rough ridges.
  // Use a frozen source grid so corrections never cascade across a sharp peak.
  const sourceHeights=heights.slice();let spikeCorrections=0,maxSpikeCorrection=0;
  const medianOf=values=>{
    values.sort((a,b)=>a-b);
    const m=values.length>>1;
    return values.length%2?values[m]:(values[m-1]+values[m])*.5;
  };
  for(let row=2;row<segments-1;row++)for(let col=2;col<segments-1;col++){
    const i=row*width+col,neighbours=[];
    for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)if(dx||dy)neighbours.push(sourceHeights[(row+dy)*width+col+dx]);
    const median=medianOf(neighbours.slice());
    const deviations=neighbours.map(value=>Math.abs(value-median));
    const localMAD=medianOf(deviations);
    const deviation=Math.abs(sourceHeights[i]-median);
    // Only isolated high/low samples inside a locally coherent terrain patch.
    if(deviation>90&&localMAD<18){
      heights[i]=median;spikeCorrections++;maxSpikeCorrection=Math.max(maxSpikeCorrection,deviation);
    }
  }
  // Edge-preserving bilateral denoise removes small raster spikes without
  // averaging across real ridgelines or flattening steep mountain faces.
  const denoiseSource=heights.slice(),spatial=[1,2,1],rangeSigma=38;
  for(let row=1;row<segments;row++)for(let col=1;col<segments;col++){
    const i=row*width+col,centre=denoiseSource[i];let sum=0,weightSum=0;
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
      const value=denoiseSource[(row+dy)*width+col+dx],delta=value-centre;
      const spatialWeight=spatial[dx+1]*spatial[dy+1];
      const rangeWeight=Math.exp(-(delta*delta)/(2*rangeSigma*rangeSigma));
      const weight=spatialWeight*rangeWeight;
      sum+=value*weight;weightSum+=weight;
    }
    if(weightSum>0)heights[i]=centre+(sum/weightSum-centre)*.24;
  }
  const base=heights[Math.floor(segments/2)*width+Math.floor(segments/2)];
  let min=Infinity,max=-Infinity;for(const h of heights){min=Math.min(min,h);max=Math.max(max,h);}
  const cubic=(p0,p1,p2,p3,t)=>{
    const t2=t*t,t3=t2*t;
    return .5*((2*p1)+(-p0+p2)*t+(2*p0-5*p1+4*p2-p3)*t2+(-p0+3*p1-3*p2+p3)*t3);
  };
  const heightAt=(x,z)=>{
    const gx=Math.max(0,Math.min(segments,(x+radius)/(radius*2)*segments));
    const gz=Math.max(0,Math.min(segments,(radius-z)/(radius*2)*segments));
    const x0=Math.floor(gx),z0=Math.floor(gz),fx=gx-x0,fz=gz-z0;
    const rows=[],neighbourhood=[];
    for(let dy=-1;dy<=2;dy++){
      const row=Math.max(0,Math.min(segments,z0+dy)),samples=[];
      for(let dx=-1;dx<=2;dx++){
        const col=Math.max(0,Math.min(segments,x0+dx)),value=heights[row*width+col];
        samples.push(value);neighbourhood.push(value);
      }
      rows.push(cubic(samples[0],samples[1],samples[2],samples[3],fx));
    }
    // Clamping to the local 4x4 sample range keeps cubic interpolation smooth
    // without introducing artificial peaks or troughs between DEM samples.
    return Math.max(Math.min(...neighbourhood),Math.min(Math.max(...neighbourhood),cubic(rows[0],rows[1],rows[2],rows[3],fz)));
  };
  return {radius,segments,width,heights,base,min,max,heightAt,spikeCorrections,maxSpikeCorrection,source:elevationSource};
}
