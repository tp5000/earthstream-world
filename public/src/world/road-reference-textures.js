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
 // Retain the native 2K source pixels; the second source copy makes the
 // road texture 1:2 without stretching or downsampling the asphalt detail.
 const resolutionScale=8;
 canvas.width=2048;canvas.height=4096;
 const ctx=canvas.getContext("2d",{alpha:false});
 if(!ctx)return null;
 ctx.imageSmoothingEnabled=false;
 ctx.scale(resolutionScale,resolutionScale);
 const tex=new THREE.CanvasTexture(canvas);
 tex.userData.earthstreamShared=true;
 tex.wrapS=tex.wrapT=THREE.RepeatWrapping;tex.colorSpace=THREE.SRGBColorSpace;
 tex.magFilter=THREE.LinearFilter;tex.minFilter=THREE.LinearMipmapLinearFilter;tex.generateMipmaps=true;
 function paint(fallbackImage=null){
   ctx.fillStyle="#777b7d";ctx.fillRect(0,0,256,512);
   const image=baseTexture?.image;
   if(image&&(image.naturalWidth||image.width)>0&&(image.naturalHeight||image.height)>0){
     // Draw two exact 2048x2048 copies of the original source image.
     ctx.drawImage(image,0,0,256,256);
     ctx.drawImage(image,0,256,256,256,256);
   }else{
     ctx.fillStyle="#777b7d";ctx.fillRect(0,0,256,512);
   }
   if(marked){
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
     }else{
       // Local one-lane access roads stay unmarked rather than receiving
       // a misleading centre stripe.
     }
   }
   tex.needsUpdate=true;
 }
 tex.userData.earthstreamSetAsphaltSource=source=>{
   if(!source?.image)return false;
   asphaltSource=source;
   paint();
   return true;
 };
 // Poly Haven supplies the asphalt itself; only lane paint is authored here.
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
