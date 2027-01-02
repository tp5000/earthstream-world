import * as THREE from "three";
import {OrbitControls} from "three/addons/controls/OrbitControls.js";
import {formatCoordinate,geoToWorld} from "./core/geo.js?v=2";
import {geocodePlace} from "./core/data-sources.js?v=13";
import {PlayerController} from "./world/player-controller.js?v=7";
import {WorldStreamer,WORLD_RENDER_DISTANCE,WORLD_LOAD_DISTANCE,EARTH_WORLD_ID} from "./world/world-streamer-cc0.js?v=25";
import {loadSurfaceTextures} from "./world/surface-materials-natural.js?v=16";
import {createAvatar,updateAvatarPose} from "./world/avatar.js?v=3";
import {EarthWorldMesh} from "./world/earth-world-mesh.js?v=10";

const SAMPLE={lat:29.5826,lon:80.2181,name:"Pithoragarh, Uttarakhand"};
const $=id=>document.getElementById(id);
window.__earthstreamMainStarted=true;
window.__earthstreamWorldReady=false;
function showEngineFailure(message){
  const detail=String(message||"Unknown startup error").replace(/\s+/g," ").slice(0,180);
  const state=$("engineState"),pill=$("statusPill"),toastNode=$("toast");
  if(state)state.textContent="ENGINE ERROR";
  if(pill)pill.textContent="ERROR";
  if(toastNode){toastNode.textContent="EarthStream startup failed: "+detail;toastNode.classList.add("show");}
  console.error("EarthStream startup failure:",detail);
}
window.addEventListener("error",event=>{
  if(event.target!==window)return;
  showEngineFailure(event.message||event.error?.message||"A JavaScript runtime error stopped the game.");
});
window.addEventListener("unhandledrejection",event=>{
  showEngineFailure(event.reason?.message||event.reason||"An unhandled asynchronous error stopped the game.");
});
let p2pSession;
const remotePlayers=new Map();
// Bootstrap peer discovery before WebGL/terrain initialization. Even a device
// with slow or unavailable graphics can announce itself to the shared world.
p2pSession=new EarthWorldMesh({onStatus:info=>{
  $("p2pStatus").textContent=info.state==="connected"?"SHARED EARTH · DIRECT P2P":info.state==="offline"?"MULTIPLAYER OFF":"AUTO DISCOVERY · "+(info.detail||"SEARCHING");
  updateP2PRoster();
},onMessage:handleP2PPacket});
$("p2pPlayerName").addEventListener("change",()=>{p2pSession.name=cleanPlayerName();});
p2pSession.start(cleanPlayerName());
p2pSession.setLocation(SAMPLE.lat,SAMPLE.lon).catch(error=>console.warn("Initial P2P area discovery:",error));
window.addEventListener("pagehide",()=>p2pSession.disconnect());
window.addEventListener("pageshow",()=>{if(!p2pSession.running)p2pSession.start(cleanPlayerName());});
const LOW_POWER_RENDER=matchMedia("(pointer: coarse)").matches||(navigator.deviceMemory||8)<=8||(navigator.hardwareConcurrency||8)<=8||!!navigator.connection?.saveData;
const MAX_PIXEL_RATIO=LOW_POWER_RENDER?1:1.2;
const MIN_PIXEL_RATIO=LOW_POWER_RENDER?.62:.76;
const BASE_PIXEL_RATIO=Math.min(devicePixelRatio||1,MAX_PIXEL_RATIO);
let activePixelRatio=BASE_PIXEL_RATIO,lowFpsSamples=0,highFpsSamples=0;
const scene=new THREE.Scene();
scene.background=new THREE.Color(0x91a99b);
scene.fog=new THREE.Fog(0x91a99b,LOW_POWER_RENDER?2400:4600,LOW_POWER_RENDER?5200:11000);
const camera=new THREE.PerspectiveCamera(48,innerWidth/innerHeight,.5,30000);
camera.position.set(2600,2200,2600);
const renderer=new THREE.WebGLRenderer({antialias:!LOW_POWER_RENDER,powerPreference:LOW_POWER_RENDER?"low-power":"high-performance",stencil:false,depth:true,preserveDrawingBuffer:false});
renderer.setPixelRatio(activePixelRatio);
renderer.setSize(innerWidth,innerHeight);
renderer.outputColorSpace=THREE.SRGBColorSpace;
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.06;
$("viewport").appendChild(renderer.domElement);
const controls=new OrbitControls(camera,renderer.domElement);
controls.enableDamping=true;controls.dampingFactor=.065;controls.minDistance=90;controls.maxDistance=9500;controls.maxPolarAngle=Math.PI*.49;controls.zoomToCursor=true;controls.target.set(0,0,0);

scene.add(new THREE.HemisphereLight(0xeaf3ed,0x766f62,1.5));
const sun=new THREE.DirectionalLight(0xfff5e6,1.52);sun.position.set(-900,1800,1100);scene.add(sun);
const fill=new THREE.DirectionalLight(0xc2d8ea,.36);fill.position.set(1200,900,-1300);scene.add(fill);
let activeOrigin=null,activeGrid=null,lastRegionName=SAMPLE.name;
let fpsFrames=0,fpsStart=performance.now(),previousFrame=fpsStart;
let worldStats={loaded:0,rendered:0,buildings:0,roads:0,trees:0};
const worldStreamer=new WorldStreamer({scene,onStatus:stats=>{
  worldStats=stats;
  $("engineState").textContent="WORLD ONLINE · "+stats.rendered+" SECTORS";
  if($("worldSectorReadout"))$("worldSectorReadout").textContent=stats.rendered+" ACTIVE SECTORS";
},onChange:(grid,footprints,terrainRoot)=>{
  activeGrid=grid;
  if(playerController)playerController.configure(grid,footprints,terrainRoot);
}});
const loadedLayers=worldStreamer.layers;
const playerController=new PlayerController({scene,camera,orbitControls:controls,canvas:renderer.domElement,onNotice:message=>toast(message),onState:(active,info)=>{
  $("playerModeText").textContent=active?"ROLEPLAY · ON FOOT":"CONNECTING";
  document.body.classList.toggle("player-mode",active);
  camera.far=active?2200:30000;camera.updateProjectionMatrix();
  scene.fog.near=active?850:2600;scene.fog.far=active?2100:6200;
  if(active&&info?.spawn)toast("Welcome to Earthstream. Use the joystick to move and swipe the world to look around.");
}});

let remoteTarget=new THREE.Vector3(),remoteYaw=0,lastP2PSendAt=0,lastP2PSequence=0,lastP2PCellCheckAt=0;
let remotePlayerName="Player",guestSpawnOffsetApplied=false,helloRoomSent=null;
function cleanPlayerName(){return Array.from(String($("p2pPlayerName")?.value||"Player")).filter(char=>char.charCodeAt(0)>=32).join("").trim().slice(0,24)||"Player";}
function makeRemoteAvatar(name,characterType="boy"){
  const root=createAvatar(characterType);root.name="p2p-remote-player";
  const canvas=document.createElement("canvas");canvas.width=512;canvas.height=112;
  const ctx=canvas.getContext("2d");
  if(ctx){
    ctx.fillStyle="rgba(12,20,16,.78)";ctx.fillRect(18,12,476,88);
    ctx.strokeStyle="rgba(210,226,141,.78)";ctx.lineWidth=3;ctx.strokeRect(18,12,476,88);
    ctx.fillStyle="#f0f3e9";ctx.font="bold 42px sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(String(name||"Player").slice(0,24),256,57);
  }
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
  const labelMaterial=new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false});
  const label=new THREE.Sprite(labelMaterial);
  label.position.y=2.48;label.scale.set(3.6,.78,1);root.add(label);
  root.userData.labelTexture=texture;root.userData.labelMaterial=labelMaterial;root.userData.nameLabel=label;
  root.userData.playerName=String(name||"Player").slice(0,24);
  root.userData.running=false;root.userData.sitting=false;root.userData.jumping=false;root.userData.attackUntil=0;
  return root;
}
function removeRemoteAvatar(peerId=null){
  const ids=peerId===null?[...remotePlayers.keys()]:[String(peerId)];
  for(const id of ids){
    const avatar=remotePlayers.get(id);if(!avatar)continue;
    scene.remove(avatar);
    // Body geometry/materials are shared by every remote avatar; only per-player
    // label resources are released when that player leaves the visible area.
    avatar.userData.labelMaterial?.dispose();avatar.userData.labelTexture?.dispose();remotePlayers.delete(id);
  }
}
function appendP2PChat(name,message){
  const log=$("p2pChatLog");if(!log)return;
  const prefix=String(name||"Player").slice(0,24);
  const line=prefix+": "+String(message||"").slice(0,180);
  const existing=log.dataset.started==="yes"?log.textContent+"\n":"";
  const lines=(existing+line).split("\n").slice(-8);
  log.textContent=lines.join("\n");log.dataset.started="yes";log.scrollTop=log.scrollHeight;
}
function handleP2PPacket(packet,meta={}){
  const sender=packet.__earthstreamSender||{};
  const peerId=String(sender.peerId||packet.peerId||meta.peerId||"").slice(0,96);
  const name=Array.from(String(meta.name||sender.name||packet.name||"Player")).filter(char=>char.charCodeAt(0)>=32&&char.charCodeAt(0)!==127).join("").trim().slice(0,24)||"Player";
  if(packet.type==="hello"){
    if(!peerId)return;
    let avatar=remotePlayers.get(peerId);
    if(avatar){avatar.userData.playerName=name;avatar.userData.lastPacketAt=Date.now();}
    return;
  }
  if(packet.type==="state"){
    if(!peerId)return;
    const lat=Number(packet.lat),lon=Number(packet.lon),elevation=Number(packet.elevation),yaw=Number(packet.yaw),sequence=Number(packet.sequence)||0;
    if(![lat,lon,elevation,yaw].every(Number.isFinite)||Math.abs(lat)>85||Math.abs(lon)>180||Math.abs(elevation)>12000||!worldStreamer.anchorWorld)return;
    const absolute=geoToWorld(lon,lat);
    const x=absolute.x-worldStreamer.anchorWorld.x,z=worldStreamer.anchorWorld.y-absolute.y,y=elevation-(worldStreamer.worldBase||0);
    const distance=Math.hypot(x,z),visibilityRadius=(activeGrid?.radius||1600)+120;
    if(distance>visibilityRadius){if(remotePlayers.has(peerId)){removeRemoteAvatar(peerId);updateP2PRoster();}return;}
    const characterType=packet.character==="girl"?"girl":"boy";
    let avatar=remotePlayers.get(peerId);
    if(avatar&&avatar.userData.characterType!==characterType){removeRemoteAvatar(peerId);avatar=null;}
    if(!avatar){avatar=makeRemoteAvatar(name,characterType);avatar.userData.peerId=peerId;avatar.userData.playerName=name;avatar.userData.target=new THREE.Vector3(x,y,z);avatar.userData.targetYaw=yaw;avatar.userData.lastSequence=0;avatar.userData.samples=[];avatar.userData.renderTarget=new THREE.Vector3(x,y,z);avatar.userData.lastSampleReceiveAt=0;avatar.userData.sampleGapAverage=40;avatar.userData.sampleJitter=0;avatar.position.set(x,y,z);scene.add(avatar);remotePlayers.set(peerId,avatar);appendP2PChat("SYSTEM",name+" joined the nearby area.");updateP2PRoster();}
    if(sequence&&sequence<=avatar.userData.lastSequence)return;
    const receivedAt=performance.now(),position=new THREE.Vector3(x,y,z);
    avatar.userData.target.copy(position);avatar.userData.targetYaw=yaw;avatar.userData.moving=!!packet.moving;
    avatar.userData.running=!!packet.running;avatar.userData.sitting=!!packet.sitting;avatar.userData.jumping=!!packet.jumping;
    if(packet.attacking)avatar.userData.attackUntil=performance.now()+420;
    avatar.userData.lastPacketAt=Date.now();avatar.userData.playerName=name;
    const samples=avatar.userData.samples||(avatar.userData.samples=[]);
    const sourceClock=meta.clockSynced===true;
    let sampleAt=sourceClock&&Number.isFinite(meta.sampleAt)?Number(meta.sampleAt):receivedAt;
    if(avatar.userData.sampleClockMode!==sourceClock){
      samples.length=0;avatar.userData.sampleClockMode=sourceClock;avatar.userData.lastSampleReceiveAt=0;
      // Bridge the clock-mode switch from the currently rendered pose, avoiding
      // a one-time snap when the first clock-offset measurement becomes ready.
      if(sourceClock)samples.push({at:sampleAt-160,position:avatar.position.clone(),yaw:avatar.rotation.y});
    }
    const lastSample=samples[samples.length-1];
    if(lastSample&&sampleAt<=lastSample.at)sampleAt=lastSample.at+1;
    const previousAt=avatar.userData.lastSampleReceiveAt;
    if(previousAt){
      // Measure cadence on the sender timeline, not packet arrival time.
      const gap=Math.min(500,Math.max(1,sampleAt-previousAt));
      const average=avatar.userData.sampleGapAverage||40;
      avatar.userData.sampleJitter=(avatar.userData.sampleJitter||0)*.82+Math.abs(gap-average)*.18;
      avatar.userData.sampleGapAverage=average*.88+gap*.12;
    }
    avatar.userData.lastSampleReceiveAt=sampleAt;
    avatar.userData.sampleRttMs=Number(meta.rttMs)||avatar.userData.sampleRttMs||0;
    samples.push({at:sampleAt,position,yaw});while(samples.length>12)samples.shift();
    if(sequence)avatar.userData.lastSequence=sequence;
    return;
  }
  if(packet.type==="area-reset"){
    removeRemoteAvatar();updateP2PRoster();return;
  }
  if(packet.type==="leave"){
    if(peerId&&remotePlayers.has(peerId)){removeRemoteAvatar(peerId);appendP2PChat("SYSTEM",name+" left the world.");updateP2PRoster();}
    return;
  }
  if(packet.type==="chat"){
    const message=String(packet.text||"").slice(0,180);if(message)appendP2PChat(name,message);
  }
}
function updateP2PRoster(){
 const players=[...remotePlayers.values()];
 $("p2pPeerCount").textContent=players.length+" VISIBLE PLAYERS · "+(p2pSession?.peerCount||0)+" DIRECT LINKS";
 $("p2pRoster").textContent=players.map(player=>player.userData.playerName||"Player").slice(0,24).join(" · ")||"Searching for nearby players…";
}

function sendP2PChat(){
  const field=$("p2pChatInput"),message=String(field.value||"").trim().slice(0,180);if(!message)return;
  if(!p2pSession.connected){toast("Connect to a peer before sending RP chat.");return;}
  if(p2pSession.send({type:"chat",name:cleanPlayerName(),text:message,sentAt:Date.now()})){appendP2PChat(cleanPlayerName(),message);field.value="";}
}
$("p2pSendChat").addEventListener("click",sendP2PChat);
$("p2pChatInput").addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();sendP2PChat();}});
let savedCharacter="boy";
try{savedCharacter=localStorage.getItem("earthstream-character")==="girl"?"girl":"boy";}catch{}
$("characterSelect").value=savedCharacter;playerController.setCharacterType(savedCharacter);
$("characterSelect").addEventListener("change",()=>{
  const type=$("characterSelect").value==="girl"?"girl":"boy";
  playerController.setCharacterType(type);
  try{localStorage.setItem("earthstream-character",type);}catch{}
});
$("menuToggle").addEventListener("click",()=>{
  const open=document.body.classList.toggle("menu-open");
  $("menuToggle").setAttribute("aria-expanded",String(open));
  if(open){joystickPointer=null;movementStick.style.transform="translate(-50%,-50%)";playerController.setMoveVector(0,0);playerController.setRunActive(false);$("runButton").setAttribute("aria-pressed","false");}
});
$("runButton").addEventListener("click",()=>{
  const active=!playerController.runActive;playerController.setRunActive(active);
  $("runButton").setAttribute("aria-pressed",String(active));
});
$("jumpButton").addEventListener("click",()=>playerController.jump());
$("sitButton").addEventListener("click",()=>{
  const sitting=playerController.toggleSit();
  $("sitButton").setAttribute("aria-pressed",String(sitting));
  $("sitButton").querySelector("small").textContent=sitting?"STAND":"SIT";
});
$("fireButton").addEventListener("click",()=>playerController.attack());

const movementPad=$("movementPad"),movementStick=$("movementStick");
let joystickPointer=null;
function updateJoystick(event){
  if(!movementPad||joystickPointer!==event.pointerId)return;
  const rect=movementPad.getBoundingClientRect(),cx=rect.left+rect.width*.5,cy=rect.top+rect.height*.5;
  const radius=rect.width*.34,dx=event.clientX-cx,dy=event.clientY-cy,length=Math.hypot(dx,dy),scale=length>radius?radius/length:1;
  const x=dx*scale,y=dy*scale;
  movementStick.style.transform=`translate(calc(-50% + ${x}px),calc(-50% + ${y}px))`;
  playerController.setMoveVector(x/radius,y/radius);
}
function releaseJoystick(event){
  if(joystickPointer!==event.pointerId)return;
  joystickPointer=null;playerController.setMoveVector(0,0);
  movementStick.style.transform="translate(-50%,-50%)";
}
movementPad.addEventListener("pointerdown",event=>{
  event.preventDefault();joystickPointer=event.pointerId;movementPad.setPointerCapture?.(event.pointerId);updateJoystick(event);
});
movementPad.addEventListener("pointermove",updateJoystick);
movementPad.addEventListener("pointerup",releaseJoystick);
movementPad.addEventListener("pointercancel",releaseJoystick);
movementPad.addEventListener("lostpointercapture",releaseJoystick);

function progress(percent,message){
  const bar=$("progressBar"),label=$("progressText");
  if(bar)bar.style.width=Math.max(0,Math.min(100,percent))+"%";
  if(label)label.textContent=message;
  const state=$("engineState");if(state)state.textContent=message.toUpperCase().slice(0,38);
}
function toast(message){
  const node=$("toast");node.textContent=message;node.classList.add("show");
  clearTimeout(toast.timer);toast.timer=setTimeout(()=>node.classList.remove("show"),4200);
}
function setStatus(text){$("statusPill").textContent=text.toUpperCase().slice(0,16);}
function updateWorldLod(){
  const focus=playerController.active?playerController.position:controls.target;
  for(const chunk of worldStreamer.chunks.values()){
    const distance=worldStreamer.distanceToChunk(chunk,focus.x,focus.z);
    const tier=distance<360?2:distance<1150?1:0;
    chunk.lodTier=tier;
    if(chunk.lodAppliedTier!==tier){
      chunk.placements.buildings?.traverse(child=>{
        if(child.userData?.closeDetails)child.userData.closeDetails.visible=tier>=2;
      });
      chunk.placements.roads?.traverse(child=>{
        if(child.userData?.closeDetails)child.userData.closeDetails.visible=tier>=2;
      });
      chunk.lodAppliedTier=tier;
    }
    const nearbyBuildingDetails=chunk.placements.buildingDetails;
    if(nearbyBuildingDetails)nearbyBuildingDetails.visible=tier>=2;
  }
}
function setCameraFor(grid){
  const centre=grid.heightAt(0,0)-grid.base;
  controls.target.set(0,Number.isFinite(centre)?centre:0,0);
  camera.position.set(0,Number.isFinite(centre)?centre+5:5,9);
  camera.lookAt(controls.target);controls.update();updateWorldLod();
}
const miniMapCanvas=$("miniMap"),miniMapContext=miniMapCanvas?.getContext("2d");
const fullMapCanvas=$("fullMap"),fullMapContext=fullMapCanvas?.getContext("2d");
const MINI_MAP_RANGE=650;
let activeMapRange=Math.max(WORLD_LOAD_DISTANCE,WORLD_RENDER_DISTANCE),mapOpen=false,lastMiniMapAt=0,lastFullMapAt=0;
const mapRangeLabel=range=>range*2>=1000?(range*2/1000).toFixed(1)+" KM":Math.round(range*2)+" M";
function drawMapCanvas(canvas,focus,range,circular=false,showNames=false){
  const ctx=canvas?.getContext("2d");if(!ctx||!focus)return;
  const width=canvas.width,height=canvas.height,cx=width*.5,cy=height*.5,scale=Math.min(width,height)/(range*2);
  const px=x=>cx+(x-focus.x)*scale,py=z=>cy+(z-focus.z)*scale;
  ctx.clearRect(0,0,width,height);ctx.fillStyle="#14251b";ctx.fillRect(0,0,width,height);
  ctx.save();
  if(circular){ctx.beginPath();ctx.arc(cx,cy,Math.min(width,height)*.493,0,Math.PI*2);ctx.clip();}
  ctx.strokeStyle="rgba(190,211,180,.12)";ctx.lineWidth=1;
  for(const fraction of [.25,.5,.75]){
    ctx.beginPath();ctx.arc(cx,cy,Math.min(width,height)*fraction*.5,0,Math.PI*2);ctx.stroke();
  }
  ctx.beginPath();ctx.moveTo(cx,0);ctx.lineTo(cx,height);ctx.moveTo(0,cy);ctx.lineTo(width,cy);ctx.stroke();
  for(const chunk of worldStreamer.chunks.values()){
    if(!chunk.data||worldStreamer.distanceToChunk(chunk,focus.x,focus.z)>range+80)continue;
    const features=chunk.data.features||{};
    for(const area of features.areas||[]){
      if(!area.points||area.points.length<3)continue;
      const type=area.type||"";
      if(type!=="water"&&type!=="forest"&&type!=="grassland"&&type!=="scrub"&&type!=="park")continue;
      ctx.beginPath();
      area.points.forEach((point,i)=>{
        const x=px(point.x+chunk.offsetX),y=py(point.z+chunk.offsetZ);
        if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
      });
      ctx.closePath();
      ctx.fillStyle=type==="water"?"rgba(69,150,172,.66)":type==="forest"?"rgba(49,104,65,.42)":type==="park"?"rgba(95,143,76,.46)":"rgba(95,130,75,.28)";
      ctx.fill();
    }
    for(const building of features.buildings||[]){
      if(!building.points||building.points.length<3)continue;
      ctx.beginPath();
      building.points.forEach((point,i)=>{
        const x=px(point.x+chunk.offsetX),y=py(point.z+chunk.offsetZ);
        if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
      });
      ctx.closePath();ctx.fillStyle=showNames?"rgba(216,225,210,.82)":"rgba(213,221,205,.7)";ctx.fill();
    }
    for(const road of features.roads||[]){
      if(!road.points||road.points.length<2)continue;
      const type=road.type||"";
      ctx.beginPath();
      road.points.forEach((point,i)=>{
        const x=px(point.x+chunk.offsetX),y=py(point.z+chunk.offsetZ);
        if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
      });
      ctx.lineCap="round";ctx.lineJoin="round";
      ctx.strokeStyle=["motorway","trunk"].includes(type)?"#f0d29a":["primary","secondary"].includes(type)?"#d9c69e":"#b8b8a9";
      ctx.lineWidth=Math.max(showNames?1.25:.8,["motorway","trunk"].includes(type)?3.0*scale*3:["primary","secondary"].includes(type)?2.2*scale*3:1.2*scale*3);
      ctx.stroke();
    }
  }
  for(const avatar of remotePlayers.values()){
    const position=avatar.position;if(Math.hypot(position.x-focus.x,position.z-focus.z)>range)continue;
    const x=px(position.x),y=py(position.z);
    ctx.save();ctx.translate(x,y);ctx.rotate(avatar.rotation.y);
    ctx.beginPath();ctx.moveTo(0,-7);ctx.lineTo(4.5,4);ctx.lineTo(0,2);ctx.lineTo(-4.5,4);ctx.closePath();
    ctx.fillStyle="#ff796d";ctx.strokeStyle="#351d1a";ctx.lineWidth=1.2;ctx.fill();ctx.stroke();ctx.restore();
    if(showNames){ctx.font="600 11px sans-serif";ctx.textAlign="left";ctx.fillStyle="#f5d9d3";ctx.fillText(String(avatar.userData.playerName||"Player").slice(0,16),x+7,y-6);}
  }
  ctx.restore();
  if(circular){
    ctx.strokeStyle="rgba(216,231,211,.54)";ctx.lineWidth=2;
    ctx.beginPath();ctx.arc(cx,cy,Math.min(width,height)*.493,0,Math.PI*2);ctx.stroke();
  }
  const localHeading=playerController.player?.rotation.y??playerController.yaw;
  ctx.save();ctx.translate(cx,cy);ctx.rotate(localHeading);
  ctx.beginPath();ctx.moveTo(0,-(showNames?15:10));ctx.lineTo(showNames?9:7,showNames?10:8);ctx.lineTo(0,showNames?6:5);ctx.lineTo(showNames?-9:-7,showNames?10:8);ctx.closePath();
  ctx.fillStyle="#e2edaa";ctx.strokeStyle="#172318";ctx.lineWidth=2;ctx.fill();ctx.stroke();ctx.restore();
  if(showNames){
    ctx.fillStyle="#f3f4e7";ctx.font="700 10px sans-serif";ctx.fillText("YOU",cx+10,cy-12);
  }
}
function drawMiniMap(now,focus){
  if(!miniMapCanvas||!focus)return;
  if(now-lastMiniMapAt>=220){drawMapCanvas(miniMapCanvas,focus,MINI_MAP_RANGE,true,false);lastMiniMapAt=now;}
  if(mapOpen&&fullMapCanvas&&now-lastFullMapAt>=420){
    drawMapCanvas(fullMapCanvas,focus,activeMapRange,false,true);lastFullMapAt=now;
  }
}
function setMapRange(next){
  activeMapRange=Math.max(500,Math.min(WORLD_LOAD_DISTANCE+1800,next));
  $("fullMapRange").textContent=mapRangeLabel(activeMapRange)+" DIAMETER";
  lastFullMapAt=0;
}
function openFullMap(){
  mapOpen=true;$("fullMapModal").hidden=false;setMapRange(activeMapRange);
  joystickPointer=null;playerController.setMoveVector(0,0);playerController.setRunActive(false);
  movementStick.style.transform="translate(-50%,-50%)";$("runButton").setAttribute("aria-pressed","false");
  lastFullMapAt=0;
}
function closeFullMap(){mapOpen=false;$("fullMapModal").hidden=true;}
$("openMapButton").addEventListener("click",openFullMap);
$("closeMapButton").addEventListener("click",closeFullMap);
$("mapZoomIn").addEventListener("click",()=>setMapRange(activeMapRange*.72));
$("mapZoomOut").addEventListener("click",()=>setMapRange(activeMapRange*1.35));
document.addEventListener("keydown",event=>{if(event.key==="Escape"&&mapOpen)closeFullMap();});
async function loadRegion(place,name){
  removeRemoteAvatar();
  playerController.stop({restore:false});
  activeGrid=null;
  $("searchForm").querySelector("button").disabled=true;$("locateButton").disabled=true;$("sampleButton").disabled=true;
  const origin={lat:Number(place.lat),lon:Number(place.lon)};
  p2pSession.setLocation(origin.lat,origin.lon).catch(error=>console.warn("P2P area change:",error));
  lastRegionName=name||"Selected region";
  $("regionName").textContent=lastRegionName.length>48?lastRegionName.slice(0,45)+"…":lastRegionName;
  $("coordinateReadout").textContent=formatCoordinate(origin.lat,"lat")+" · "+formatCoordinate(origin.lon,"lon");
  setStatus("Binding world");progress(5,"Anchoring location in the shared Earth coordinate system…");
  try{
    const started=await worldStreamer.start(origin);
    if(!started)throw new Error("The central world sector could not be initialised.");
    activeOrigin=worldStreamer.getAnchor();
    activeGrid=worldStreamer.getWorldGrid();
    playerController.configure(activeGrid,worldStreamer.getCollisionFootprints(),worldStreamer.getTerrainRoot());
    setCameraFor(activeGrid);
    const entered=playerController.start(activeGrid,worldStreamer.getCollisionFootprints(),worldStreamer.getTerrainRoot());
    if(!entered)throw new Error("No safe on-foot spawn point could be found in this area.");
    const address=worldStreamer.worldAddress(0,0);
    $("coordinateReadout").title=EARTH_WORLD_ID+" · chunk "+address.chunkX+":"+address.chunkY;
    window.__earthstreamWorldReady=true;
    progress(100,"World ready. Nearby sectors stream around your character.");
    setStatus("World online");
    $("searchForm").querySelector("button").disabled=false;$("locateButton").disabled=false;$("sampleButton").disabled=false;
    toast("You are now in the world. Move with the joystick and open the local map to navigate.");
  }catch(error){
    window.__earthstreamWorldReady=false;
    console.error("World initialisation failed:",error);
    setStatus("Load failed");progress(0,error.message||"Could not load the selected world sector.");
    toast(error.message||"World sector could not be loaded.");
    $("searchForm").querySelector("button").disabled=false;$("locateButton").disabled=false;$("sampleButton").disabled=false;
  }
}
async function searchLocation(value){
  const raw=value.trim();if(!raw)return;
  const pair=raw.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if(pair){
    const lat=Number(pair[1]),lon=Number(pair[2]);
    if(Math.abs(lat)>85||Math.abs(lon)>180){toast("Coordinates are outside supported map coverage.");return;}
    await loadRegion({lat,lon},raw);return;
  }
  setStatus("Searching");progress(3,"Finding geographic coordinates…");
  try{const result=await geocodePlace(raw);await loadRegion(result,result.name);}
  catch(error){setStatus("Search failed");progress(0,error.message);toast(error.message);$("searchForm").querySelector("button").disabled=false;}
}
$("searchForm").addEventListener("submit",event=>{event.preventDefault();searchLocation($("placeInput").value);});
$("sampleButton").addEventListener("click",()=>{$("placeInput").value=SAMPLE.name;loadRegion(SAMPLE,SAMPLE.name);});
$("locateButton").addEventListener("click",()=>{
  if(!navigator.geolocation){toast("This browser does not provide location access.");return;}
  setStatus("Locating");navigator.geolocation.getCurrentPosition(
    pos=>loadRegion({lat:pos.coords.latitude,lon:pos.coords.longitude},"Device location"),
    error=>{setStatus("Location failed");toast(error.message||"Location permission was not granted.");},
    {enableHighAccuracy:false,maximumAge:60000,timeout:15000}
  );
});
function updateRenderScale(next){
  const clamped=Math.max(MIN_PIXEL_RATIO,Math.min(BASE_PIXEL_RATIO,next));
  if(Math.abs(clamped-activePixelRatio)<.015)return;
  activePixelRatio=clamped;renderer.setPixelRatio(activePixelRatio);renderer.setSize(innerWidth,innerHeight);
}
window.addEventListener("resize",()=>{
  camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();
  renderer.setPixelRatio(activePixelRatio);renderer.setSize(innerWidth,innerHeight);
});
document.addEventListener("visibilitychange",()=>{previousFrame=performance.now();});
renderer.setAnimationLoop(()=>{
  if(document.hidden){previousFrame=performance.now();return;}
  const now=performance.now(),dt=Math.min(.05,(now-previousFrame)/1000);previousFrame=now;
  if(playerController.active)playerController.update(dt);else controls.update();
  const focus=playerController.active?playerController.position:controls.target;
  const originShift=worldStreamer.update(focus.x,focus.z);
  // Perform at most one world-layer mesh build per animation frame.
  worldStreamer.processRenderQueue();
  worldStreamer.flushCollisionSync();
  if(originShift){
    camera.position.x-=originShift.x;camera.position.z-=originShift.z;
    controls.target.x-=originShift.x;controls.target.z-=originShift.z;
    playerController.rebase(originShift.x,originShift.z);
    for(const avatar of remotePlayers.values()){
      avatar.position.x-=originShift.x;avatar.position.z-=originShift.z;
      if(avatar.userData.target){avatar.userData.target.x-=originShift.x;avatar.userData.target.z-=originShift.z;}
      if(avatar.userData.renderTarget){avatar.userData.renderTarget.x-=originShift.x;avatar.userData.renderTarget.z-=originShift.z;}
      for(const sample of avatar.userData.samples||[]){sample.position.x-=originShift.x;sample.position.z-=originShift.z;}
    }
    controls.update();
  }
  if(playerController.active&&now-lastP2PCellCheckAt>=500){
    const p=playerController.position,a=worldStreamer.worldAddress(p.x,p.z);
    p2pSession.setLocation(a.latitude,a.longitude).catch(error=>console.warn("P2P area migration:",error));
    lastP2PCellCheckAt=now;
  }
  if(p2pSession.connected&&playerController.active){
    const moving=playerController.lastMove>.08,directPeerLoad=p2pSession.peerCount||0;
    const sendInterval=moving?(directPeerLoad>=9?56:directPeerLoad>=6?48:40):200;
    if(now-lastP2PSendAt>=sendInterval){
      const position=playerController.position,address=worldStreamer.worldAddress(position.x,position.z);
      const action=playerController.getActionState();
      const elevation=worldStreamer.sampleHeight(position.x,position.z)+(playerController.jumpOffset||0);
      if(Number.isFinite(elevation)){
        p2pSession.send({type:"state",sequence:++lastP2PSequence,sentAt:Date.now(),name:cleanPlayerName(),character:playerController.characterType,lat:address.latitude,lon:address.longitude,elevation,yaw:playerController.player?.rotation.y??playerController.yaw,moving:action.moving,running:action.running,jumping:action.jumping,sitting:action.sitting,attacking:action.attacking});
        lastP2PSendAt=now;
      }
    }
  }
  const staleBefore=Date.now()-10500;
  for(const [peerId,avatar] of remotePlayers){
    if(avatar.userData.lastPacketAt&&avatar.userData.lastPacketAt<staleBefore){removeRemoteAvatar(peerId);updateP2PRoster();continue;}
    const samples=avatar.userData.samples||[];
    const renderTarget=avatar.userData.renderTarget||(avatar.userData.renderTarget=new THREE.Vector3());
    const averageGap=Math.max(40,Number(avatar.userData.sampleGapAverage)||40);
    const jitter=Math.max(0,Number(avatar.userData.sampleJitter)||0);
    const rtt=Math.max(0,Number(avatar.userData.sampleRttMs)||0);
    const interpolationDelay=Math.max(145,Math.min(240,Math.max(averageGap*3.6+jitter*2,rtt*1.25+145)));
    const renderAt=now-interpolationDelay;
    let targetYaw=Number.isFinite(avatar.userData.renderYaw)?avatar.userData.renderYaw:avatar.rotation.y;
    if(samples.length){
      while(samples.length>2&&samples[1].at<renderAt)samples.shift();
      const first=samples[0],second=samples.find(sample=>sample.at>=renderAt&&sample!==first);
      if(second){
        // Timestamp-aligned linear interpolation is intentionally used here:
        // it has no spline ringing and does not depend on packet arrival cadence.
        const alpha=Math.max(0,Math.min(1,(renderAt-first.at)/Math.max(1,second.at-first.at)));
        renderTarget.lerpVectors(first.position,second.position,alpha);
        const delta=Math.atan2(Math.sin(second.yaw-first.yaw),Math.cos(second.yaw-first.yaw));
        targetYaw=first.yaw+delta*alpha;
      }else if(renderAt<first.at||!avatar.userData.moving){
        renderTarget.copy(first.position);targetYaw=first.yaw;
      }
      while(samples.length>6&&samples[2].at<renderAt)samples.shift();
    }else if(avatar.userData.target){
      renderTarget.copy(avatar.userData.target);targetYaw=Number(avatar.userData.targetYaw)||0;
    }
    avatar.userData.renderYaw=targetYaw;
    // The target itself is a continuous function of sender time, so no second
    // smoothing filter is applied (double filtering caused visible micro-shimmer).
    avatar.position.copy(renderTarget);
    avatar.rotation.y=targetYaw;
    updateAvatarPose(avatar,{moving:avatar.userData.moving,running:avatar.userData.running,sitting:avatar.userData.sitting,jumping:avatar.userData.jumping,attacking:avatar.userData.attackUntil>now},now/1000);
  }
  drawMiniMap(now,focus);
  updateWorldLod();renderer.render(scene,camera);
  fpsFrames++;
  if(now-fpsStart>1600){
    const fps=Math.round(fpsFrames*1000/(now-fpsStart));
    $("fpsReadout").textContent=fps+" FPS";
    $("engineState").textContent="EARTHSTREAM WORLD · ONLINE";
    if(fps<30){lowFpsSamples++;highFpsSamples=0;if(lowFpsSamples>=2){updateRenderScale(activePixelRatio-.1);lowFpsSamples=0;}}
    else if(fps>52){highFpsSamples++;lowFpsSamples=0;if(highFpsSamples>=3){updateRenderScale(activePixelRatio+.04);highFpsSamples=0;}}
    else{lowFpsSamples=0;highFpsSamples=0;}
    fpsFrames=0;fpsStart=now;
  }
});
async function bootEarthstream(){
  document.body.classList.remove("menu-open");
  $("menuToggle").setAttribute("aria-expanded","false");
  $("miniMapRange").textContent=mapRangeLabel(MINI_MAP_RANGE);
  setMapRange(activeMapRange);
  // Get the first playable terrain on screen before starting the large
  // native-resolution texture downloads. On phones, doing both at once can
  // saturate network, CPU and GPU memory during the most important load phase.
  progress(5,"Connecting to streamed Earth sectors…");
  await loadRegion(SAMPLE,SAMPLE.name);
  const beginSurfaceTextures=()=>{
    let infrastructureRefreshed=false;
    loadSurfaceTextures(renderer,info=>{
      const refreshed=worldStreamer.refreshVisibleTerrainMaterials();
      if(info.infrastructureReady&&!infrastructureRefreshed){
        infrastructureRefreshed=true;
        const roadTextures=worldStreamer.refreshRoadSurfaceTextures();
        const infrastructure=worldStreamer.refreshVisibleInfrastructureMaterials();
        console.info("EarthStream native road/path diffuse maps ready; asphalt canvases refreshed:",roadTextures,"infrastructure sectors queued:",infrastructure);
      }
      console.info("EarthStream terrain surface update:",info.stage,info.loaded+"/"+info.total,"native biome maps; sectors refreshed:",refreshed);
    }).then(()=>{
      const terrainCount=worldStreamer.refreshVisibleTerrainMaterials();
      const infrastructureCount=worldStreamer.refreshVisibleInfrastructureMaterials();
      console.info("EarthStream native-resolution materials are ready. Terrain sectors:",terrainCount,"Infrastructure sectors:",infrastructureCount);
    }).catch(error=>{
      console.warn("Surface materials unavailable; keeping natural fallback terrain:",error?.message||error);
    });
  };
  // Start the first native 2K ground image immediately after the first sector
  // is playable. Downloads remain asynchronous and never block world startup.
  beginSurfaceTextures();
}
bootEarthstream().catch(error=>{
  console.error(error);setStatus("Engine error");progress(0,error.message);toast("Could not initialise the selected region.");
  $("searchForm").querySelector("button").disabled=false;$("locateButton").disabled=false;$("sampleButton").disabled=false;
});
