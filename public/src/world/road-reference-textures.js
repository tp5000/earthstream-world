import * as THREE from "three";
// Reduced asphalt swatches sampled from user-supplied unwatermarked references.
const sources=[
"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABUOEBIQDRUSERIYFhUZHzQiHx0dH0AuMCY0TENQT0tDSUhUXnlmVFlyWkhJaY9qcnyAh4L/2wBDARYYGB8cHz4iIj6CVklWgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoL/wAARCABAAEADASIAAhEBAxEB/8QAGAAAAwEBAAAAAAAAAAAAAAAAAQIDAAT/xAAfEAACAgMBAAMBAAAAAAAAAAAAAQIREiExQTJRcWH/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8As5gU/sW9AoB8w52tk/ehfOgNm34BzF6YBnMCmwIGgBkg5eXwk3oFgWjJN/pnJEU9szegLRkguS+iDdrVgbegOjJJCuST76TbpaYt7AWwplsUZJUAiXf4rFZWkuAcQJr4v78F3lfSqiq4akBNN2bZVRS2ZJAO+Auk6KY+UKo6ATw36Pjs2AE103o+GzYMBQKhnBmwA//Z",
"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABUOEBIQDRUSERIYFhUZHzQiHx0dH0AuMCY0TENQT0tDSUhUXnlmVFlyWkhJaY9qcnyAh4iHUWWUn5ODnXmEh4L/2wBDARYYGB8cHz4iIj6CVklWgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoL/wAARCABAAEADASIAAhEBAxEB/8QAGAAAAwEBAAAAAAAAAAAAAAAAAQMFAAL/xAAlEAACAgAEBgMBAAAAAAAAAAAAAQIxBBEhQQMFMzRhciMygnH/xAAWAQEBAQAAAAAAAAAAAAAAAAAAAgP/xAAXEQEBAQEAAAAAAAAAAAAAAAAAMQID/9oADAMBAAIRAxEAPwClj+hH2JsqKWP7deyJk3oZYjTdJlqF0aSzRnRaHDMgs2WQHUbQ1UKjY1UBUx3b/pEziUUce/gXsidxKM+cXulOjNeTN6G2RohzIG4XoDcBkbs7VC42hmfgCpzHoQ9iXxNipzHox9iXxM8tCMRW6XZstDn+hf1RaQaBlloBmA7jaG5C42hmwFPmHQj4kTZvQpY/t/0ibOjPnF7pDoLqwujNZGiHDBR00C2B3GxqoXH7HewH/9k="
];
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
 const mobile=typeof matchMedia==="function"&&matchMedia("(pointer: coarse)").matches;
 const resolutionScale=mobile?2:4;
 canvas.width=256*resolutionScale;canvas.height=512*resolutionScale;
 const ctx=canvas.getContext("2d",{alpha:false});
 ctx.scale(resolutionScale,resolutionScale);
 const tex=new THREE.CanvasTexture(canvas);
 tex.userData.earthstreamShared=true;
 tex.wrapS=tex.wrapT=THREE.RepeatWrapping;tex.colorSpace=THREE.SRGBColorSpace;
 tex.magFilter=THREE.LinearFilter;tex.minFilter=THREE.LinearMipmapLinearFilter;tex.generateMipmaps=true;
 function paint(fallbackImage=null){
   ctx.fillStyle="#777b7d";ctx.fillRect(0,0,256,512);
   const image=baseTexture?.image;
   if(image&&image.width>0&&image.height>0){
     ctx.drawImage(image,0,0,256,512);
     if(fallbackImage){ctx.save();ctx.globalAlpha=.2;ctx.drawImage(fallbackImage,0,0,256,512);ctx.restore();}
   }else if(fallbackImage)ctx.drawImage(fallbackImage,0,0,256,512);
   else{
     // Keep the placeholder neutral until the embedded clean asphalt swatch loads.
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
 const fallback=new Image();
 fallback.onload=()=>paint(fallback);
 fallback.src="data:image/jpeg;base64,"+sources[lanes>=4?1:0];
 if(baseTexture?.image&&baseTexture.image.width>0)paint();
 else paint(null);
 cache.set(key,tex);
 return tex;
}