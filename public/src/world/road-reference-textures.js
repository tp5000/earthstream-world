import * as THREE from "three";
const cache=new Map();
export function roadLaneCount(tags={},type="",width=0){
 const explicit=parseInt(tags.lanes,10);
 if(Number.isFinite(explicit)&&explicit>0)return Math.min(6,explicit);
 if(width>=10.5)return 4;
 if(width>=5.2)return 2;
 if(tags.oneway==="yes"||tags.oneway==="1")return width>=7.2?2:1;
 if(["motorway","trunk","primary","secondary"].includes(type))return width>=5.2?2:1;
 return 1;
}
export function roadReferenceTexture(lanes=1,marked=true,baseTexture=null){
 const key=lanes+":"+marked+":"+(baseTexture?.uuid||"embedded");
 if(cache.has(key))return cache.get(key);
 const canvas=document.createElement("canvas");
 canvas.width=1024;canvas.height=2048;
 const tex=new THREE.CanvasTexture(canvas);
 tex.userData.earthstreamShared=true;
 tex.wrapS=tex.wrapT=THREE.RepeatWrapping;tex.colorSpace=THREE.SRGBColorSpace;
 tex.magFilter=THREE.LinearFilter;tex.minFilter=THREE.LinearMipmapLinearFilter;tex.generateMipmaps=true;
 let asphaltSource=baseTexture;
 function paint(){
   const image=asphaltSource?.image||baseTexture?.image||null;
   const imageWidth=image?.naturalWidth||image?.width||1024;
   const resolution=Math.max(512,Math.min(2048,Math.round(imageWidth)));
   // Match the canvas to the source's native 1K/2K dimensions. The old
   // implementation first shrank the image to 256 px and then enlarged it.
   canvas.width=resolution;canvas.height=resolution*2;
   const ctx=canvas.getContext("2d",{alpha:false});
   if(!ctx)return;
   ctx.imageSmoothingEnabled=false;
   if(image){
     // Two native-resolution asphalt tiles form a continuous 1:2 road texture.
     ctx.drawImage(image,0,0,resolution,resolution);
     ctx.drawImage(image,0,resolution,resolution,resolution,resolution);
   }else{
     ctx.fillStyle="#777b7d";ctx.fillRect(0,0,canvas.width,canvas.height);
   }
   if(marked){
     const scale=resolution/256;
     ctx.save();ctx.scale(scale,scale);
     const dash=(x,color="#e8e7df",lineWidth=4)=>{
       ctx.fillStyle=color;
       for(let y=12;y<512;y+=76)ctx.fillRect(x-lineWidth/2,y,lineWidth,42);
     };
     if(lanes>=4){
       dash(64,"#e5e3db",4);dash(192,"#e5e3db",4);
       ctx.fillStyle="#e2b23c";ctx.fillRect(124,0,3,512);ctx.fillRect(130,0,3,512);
       ctx.fillStyle="#e8e6de";ctx.fillRect(3,0,2,512);ctx.fillRect(251,0,2,512);
     }else if(lanes>=2){
       dash(128,"#e7e5dd",4);
       ctx.fillStyle="#dcb44c";ctx.fillRect(5,0,2,512);ctx.fillRect(249,0,2,512);
     }
     ctx.restore();
   }
   tex.needsUpdate=true;
 }
 tex.userData.earthstreamSetAsphaltSource=source=>{
   if(!source?.image)return false;
   // Critical: store the late-arriving texture where paint() actually reads it.
   asphaltSource=source;
   paint();
   return true;
 };
 paint();
 cache.set(key,tex);
 return tex;
}
export function refreshRoadReferenceTextures(baseTexture){
 if(!baseTexture?.image)return 0;
 let updated=0;
 for(const texture of cache.values()){
   if(texture.userData?.earthstreamSetAsphaltSource?.(baseTexture))updated++;
 }
 return updated;
}
