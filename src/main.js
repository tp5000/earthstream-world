import * as THREE from "three";
import {OrbitControls} from "three/addons/controls/OrbitControls.js";
import {formatCoordinate,geoToWorld} from "./core/geo.js?v=2";
import {geocodePlace} from "./core/data-sources.js?v=8";
import {PlayerController} from "./world/player-controller.js?v=4";
import {WorldStreamer,WORLD_RENDER_DISTANCE,EARTH_WORLD_ID} from "./world/world-streamer.js?v=31";
import {loadSurfaceTextures} from "./world/surface-materials.js?v=7";
import {EarthWorldMesh} from "./world/earth-world-mesh.js?v=10";

const SAMPLE={lat:29.5826,lon:80.2181,name:"Pithoragarh, Uttarakhand"};
const $=id=>document.getElementById(id);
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
const LOW_POWER_RENDER=matchMedia("(pointer: coarse)").matches||(navigator.hardwareConcurrency||8)<=4||(navigator.deviceMemory||8)<=4||!!navigator.connection?.saveData;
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
renderer.toneMappingExposure=1.0;
$("viewport").appendChild(renderer.domElement);
const controls=new OrbitControls(camera,renderer.domElement);
controls.enableDamping=true;controls.dampingFactor=.065;controls.minDistance=90;controls.maxDistance=9500;controls.maxPolarAngle=Math.PI*.49;controls.zoomToCursor=true;controls.target.set(0,0,0);
let defaultCameraDistance=null,lastZoomReadout=-1;
function clampZoom(value,min,max){return Math.max(min,Math.min(max,value));}
function currentZoomPercent(){
  const distance=camera.position.distanceTo(controls.target),min=controls.minDistance,max=controls.maxDistance;
  return clampZoom(Math.round(100*Math.log(max/Math.max(min,Math.min(max,distance)))/Math.log(max/min)),0,100);
}
function updateZoomUi(){
  const percent=currentZoomPercent();
  if(Math.abs(percent-lastZoomReadout)<1)return;
  lastZoomReadout=percent;
  const slider=$("zoomRange"),readout=$("zoomReadout");
  if(slider)slider.value=String(percent);
  if(readout)readout.textContent=percent+"%";
}
function setCameraDistance(distance){
  const next=clampZoom(distance,controls.minDistance,controls.maxDistance);
  const direction=camera.position.clone().sub(controls.target);
  if(direction.lengthSq()<1e-8)direction.set(1,1,1);
  direction.setLength(next);
  camera.position.copy(controls.target).add(direction);
  controls.update();updateZoomUi();
}
function zoomBy(factor){setCameraDistance(camera.position.distanceTo(controls.target)*factor);}
function resetZoom(){setCameraDistance(defaultCameraDistance||Math.min(4200,controls.maxDistance));}
$("zoomIn").addEventListener("click",()=>zoomBy(.78));
$("zoomOut").addEventListener("click",()=>zoomBy(1.28));
$("zoomReset").addEventListener("click",resetZoom);
$("zoomRange").addEventListener("input",event=>{
  const percent=clampZoom(Number(event.currentTarget.value),0,100)/100;
  setCameraDistance(controls.maxDistance*Math.pow(controls.minDistance/controls.maxDistance,percent));
});
window.addEventListener("keydown",event=>{
  if(["INPUT","TEXTAREA","SELECT"].includes(event.target?.tagName))return;
  if(event.key==="+"||event.key==="="){event.preventDefault();zoomBy(.78);}
  else if(event.key==="-"||event.key==="_"){event.preventDefault();zoomBy(1.28);}
  else if(event.key==="0"){event.preventDefault();resetZoom();}
});
scene.add(new THREE.HemisphereLight(0xe4eee8,0x655f50,1.35));
const sun=new THREE.DirectionalLight(0xfff0d8,1.45);sun.position.set(-900,1800,1100);scene.add(sun);
const fill=new THREE.DirectionalLight(0xb4d0e0,.28);fill.position.set(1200,900,-1300);scene.add(fill);
let activeOrigin=null,activeGrid=null,lastRegionName=SAMPLE.name;
let fpsFrames=0,fpsStart=performance.now(),previousFrame=fpsStart,activeLodTier=-1;
let worldStats={loaded:0,rendered:0,buildings:0,roads:0,trees:0};
const worldStreamer=new WorldStreamer({scene,onStatus:stats=>{
  worldStats=stats;
  $("statRoads").textContent=String(stats.roads);
  $("statBuildings").textContent=String(stats.buildings);
  $("statTrees").textContent=String(stats.trees);
  if(Number.isFinite(stats.minElevation)&&Number.isFinite(stats.maxElevation))$("statElevation").textContent=Math.round(stats.minElevation)+"–"+Math.round(stats.maxElevation)+" m";
  $("progressText").textContent=stats.rendered+" nearby sectors rendered · "+stats.loaded+" sectors ready · "+(stats.renderDistance/1000).toFixed(1)+" km render radius";
  $("engineState").textContent="WORLD "+stats.rendered+" NEAR SECTORS";
  $("worldSectorReadout").textContent=stats.rendered+" ACTIVE SECTORS";
},onChange:(grid,footprints,terrainRoot)=>{
  activeGrid=grid;
  if(playerController)playerController.configure(grid,footprints,terrainRoot);
}});
const loadedLayers=worldStreamer.layers;
const playerController=new PlayerController({scene,camera,orbitControls:controls,canvas:renderer.domElement,onNotice:message=>toast(message),onState:(active,info)=>{
  $("exploreButton").innerHTML=active?'<span class="button-dot"></span> EXIT WALK MODE':'<span class="button-dot"></span> ENTER WALK MODE';
  $("playerModeText").textContent=active?"ON FOOT":"FREE CAMERA";
  $("playerPad").hidden=!active;
  $("speedButton").hidden=!active;
  $("walkHint").hidden=!active;
  document.body.classList.toggle("player-mode",active);
  camera.far=active?2450:30000;camera.updateProjectionMatrix();
  scene.fog.near=active?1250:2600;scene.fog.far=active?2250:6200;
  if(active&&info?.spawn)toast("Walking mode active. Tap ground to navigate, drag to look, or use WASD.");
  
}});

let remoteTarget=new THREE.Vector3(),remoteYaw=0,lastP2PSendAt=0,lastP2PSequence=0,lastP2PCellCheckAt=0;
let remotePlayerName="Player",guestSpawnOffsetApplied=false,helloRoomSent=null;
function cleanPlayerName(){return Array.from(String($("p2pPlayerName")?.value||"Player")).filter(char=>char.charCodeAt(0)>=32).join("").trim().slice(0,24)||"Player";}
const REMOTE_AVATAR_SHARED={
  jacket:new THREE.MeshStandardMaterial({color:0x3f87a8,roughness:.9}),
  skin:new THREE.MeshStandardMaterial({color:0xc9956b,roughness:1}),
  dark:new THREE.MeshStandardMaterial({color:0x26303a,roughness:1}),
  bodyGeometry:new THREE.CapsuleGeometry(.31,.72,4,8),
  headGeometry:new THREE.SphereGeometry(.22,12,9),
  legsGeometry:new THREE.BoxGeometry(.42,.48,.28)
};
function makeRemoteAvatar(name){
  const root=new THREE.Group();root.name="p2p-remote-player";
  const body=new THREE.Mesh(REMOTE_AVATAR_SHARED.bodyGeometry,REMOTE_AVATAR_SHARED.jacket);body.position.y=1.14;root.add(body);
  const head=new THREE.Mesh(REMOTE_AVATAR_SHARED.headGeometry,REMOTE_AVATAR_SHARED.skin);head.position.y=1.82;root.add(head);
  const legs=new THREE.Mesh(REMOTE_AVATAR_SHARED.legsGeometry,REMOTE_AVATAR_SHARED.dark);legs.position.y=.43;root.add(legs);
  const canvas=document.createElement("canvas");canvas.width=512;canvas.height=112;
  const ctx=canvas.getContext("2d");ctx.fillStyle="rgba(12,20,16,.78)";ctx.fillRect(18,12,476,88);
  ctx.strokeStyle="rgba(210,226,141,.78)";ctx.lineWidth=3;ctx.strokeRect(18,12,476,88);
  ctx.fillStyle="#f0f3e9";ctx.font="bold 42px sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(String(name||"Player").slice(0,24),256,57);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
  const labelMaterial=new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false});
  const label=new THREE.Sprite(labelMaterial);
  label.position.y=2.55;label.scale.set(3.6,.78,1);root.add(label);
  root.userData.networkMaterials=[REMOTE_AVATAR_SHARED.jacket,REMOTE_AVATAR_SHARED.skin,REMOTE_AVATAR_SHARED.dark];
  root.userData.labelTexture=texture;root.userData.labelMaterial=labelMaterial;root.userData.nameLabel=label;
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
    let avatar=remotePlayers.get(peerId);
    if(!avatar){avatar=makeRemoteAvatar(name);avatar.userData.peerId=peerId;avatar.userData.playerName=name;avatar.userData.target=new THREE.Vector3(x,y,z);avatar.userData.targetYaw=yaw;avatar.userData.lastSequence=0;avatar.userData.samples=[];avatar.userData.renderTarget=new THREE.Vector3(x,y,z);avatar.userData.lastSampleReceiveAt=0;avatar.userData.sampleGapAverage=40;avatar.userData.sampleJitter=0;avatar.position.set(x,y,z);scene.add(avatar);remotePlayers.set(peerId,avatar);appendP2PChat("SYSTEM",name+" joined the nearby area.");updateP2PRoster();}
    if(sequence&&sequence<=avatar.userData.lastSequence)return;
    const receivedAt=performance.now(),position=new THREE.Vector3(x,y,z);
    avatar.userData.target.copy(position);avatar.userData.targetYaw=yaw;avatar.userData.moving=!!packet.moving;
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
$("speedButton").addEventListener("click",()=>{
  const profile=playerController.cycleSpeed();
  $("speedButton").textContent="SPEED · "+profile.label+" "+profile.walk+" M/S";
  toast("Exploration speed: "+profile.label+" ("+profile.walk+" m/s walking, "+profile.run+" m/s running)");
});
$("menuToggle").addEventListener("click",()=>{
  const open=document.body.classList.toggle("menu-open");
  $("menuToggle").setAttribute("aria-expanded",String(open));
});
$("exploreButton").addEventListener("click",()=>{
  if(playerController.active){playerController.stop();return;}
  if(!activeGrid){toast("Load a region before entering walking mode.");return;}
  const started=playerController.start(activeGrid,worldStreamer.getCollisionFootprints(),worldStreamer.getTerrainRoot());
  if(!started)toast("No safe spawn position found in this area.");
});
for(const button of document.querySelectorAll("[data-player-key]")){
  const key=button.dataset.playerKey;
  const release=event=>{event.preventDefault();playerController.setInput(key,false);};
  button.addEventListener("pointerdown",event=>{event.preventDefault();playerController.setInput(key,true);button.setPointerCapture?.(event.pointerId);});
  button.addEventListener("pointerup",release);
  button.addEventListener("pointercancel",release);
  button.addEventListener("lostpointercapture",()=>playerController.setInput(key,false));
}

function progress(percent,message){
  $("progressBar").style.width=Math.max(0,Math.min(100,percent))+"%";
  $("progressText").textContent=message;
  $("engineState").textContent=message.toUpperCase().slice(0,38);
}
function toast(message){
  const node=$("toast");node.textContent=message;node.classList.add("show");
  clearTimeout(toast.timer);toast.timer=setTimeout(()=>node.classList.remove("show"),4200);
}
function setStatus(text){$("statusPill").textContent=text.toUpperCase().slice(0,16);}
function applyLayerVisibility(){
  worldStreamer.setLayerVisible("terrain",$("layerTerrain").checked);
  worldStreamer.setLayerVisible("roads",$("layerRoads").checked);
  worldStreamer.setLayerVisible("buildings",$("layerBuildings").checked);
  worldStreamer.setLayerVisible("vegetation",$("layerVegetation").checked);
}
function updateWorldLod(){
  const distance=camera.position.distanceTo(controls.target);
  const tier=distance<950?2:distance<1850?1:0;
  activeLodTier=tier;
  for(const chunk of worldStreamer.chunks.values()){
    chunk.lodTier=tier;
    // Traverse meshes only when this sector first appears or the LOD tier changes.
    // Newly-created nearby detail overlays get a cheap visibility check each frame.
    if(chunk.lodAppliedTier!==tier){
      chunk.placements.buildings?.traverse(child=>{
        if(child.userData?.closeDetails)child.userData.closeDetails.visible=tier>=1;
      });
      chunk.placements.roads?.traverse(child=>{
        if(child.userData?.closeDetails)child.userData.closeDetails.visible=tier>=2;
      });
      chunk.lodAppliedTier=tier;
    }
    const nearbyBuildingDetails=chunk.placements.buildingDetails;
    if(nearbyBuildingDetails)nearbyBuildingDetails.visible=tier>=1;
  }
  const label=tier===2?"CLOSE · FULL":tier===1?"MID · FACADE":"FAR · LIGHT";
  const node=$("detailLodReadout");if(node)node.textContent=label;
}
function setCameraFor(grid){
  const centre=grid.heightAt(0,0)-grid.base;
  controls.target.set(0,Number.isFinite(centre)?centre:0,0);
  camera.position.set(1000,1100,1000);
  camera.lookAt(controls.target);controls.update();
  defaultCameraDistance=camera.position.distanceTo(controls.target);activeLodTier=-1;updateZoomUi();updateWorldLod();
}
const miniMapCanvas=$("miniMap");
const miniMapContext=miniMapCanvas?.getContext("2d");
const MINI_MAP_RANGE=650;
let lastMiniMapAt=0;
function drawMiniMap(now,focus){
  if(!miniMapContext||!focus||now-lastMiniMapAt<250)return;
  lastMiniMapAt=now;
  const ctx=miniMapContext,size=miniMapCanvas.width,c=size*.5,scale=size/(MINI_MAP_RANGE*2);
  const px=(x)=>c+(x-focus.x)*scale,py=(z)=>c+(z-focus.z)*scale;
  ctx.clearRect(0,0,size,size);
  ctx.fillStyle="#13251c";ctx.fillRect(0,0,size,size);
  ctx.save();ctx.beginPath();ctx.arc(c,c,size*.495,0,Math.PI*2);ctx.clip();
  ctx.strokeStyle="rgba(192,213,181,.13)";ctx.lineWidth=1;
  for(const fraction of [.33,.66]){ctx.beginPath();ctx.arc(c,c,size*fraction*.5,0,Math.PI*2);ctx.stroke();}
  ctx.beginPath();ctx.moveTo(c,0);ctx.lineTo(c,size);ctx.moveTo(0,c);ctx.lineTo(size,c);ctx.stroke();
  const chunks=[...worldStreamer.chunks.values()];
  for(const chunk of chunks){
    if(!chunk.data||Math.abs(chunk.offsetX-focus.x)>MINI_MAP_RANGE+1600||Math.abs(chunk.offsetZ-focus.z)>MINI_MAP_RANGE+1600)continue;
    const features=chunk.data.features||{};
    for(const area of features.areas||[]){
      if(area.type!=="water"||area.points.length<3)continue;
      ctx.beginPath();
      area.points.forEach((p,i)=>{const x=px(p.x+chunk.offsetX),y=py(p.z+chunk.offsetZ);if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);});
      ctx.closePath();ctx.fillStyle="rgba(76,153,170,.55)";ctx.fill();
    }
    for(const building of features.buildings||[]){
      if(building.points.length<3)continue;
      ctx.beginPath();
      building.points.forEach((p,i)=>{const x=px(p.x+chunk.offsetX),y=py(p.z+chunk.offsetZ);if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);});
      ctx.closePath();ctx.fillStyle="rgba(213,221,205,.68)";ctx.fill();
    }
    for(const road of features.roads||[]){
      if(road.points.length<2)continue;
      const type=road.type||"";
      ctx.beginPath();
      road.points.forEach((p,i)=>{const x=px(p.x+chunk.offsetX),y=py(p.z+chunk.offsetZ);if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);});
      ctx.lineCap="round";ctx.lineJoin="round";
      ctx.strokeStyle=["motorway","trunk","primary"].includes(type)?"#e4c58d":"#b7b49c";
      ctx.lineWidth=["motorway","trunk","primary"].includes(type)?2.6:["secondary","tertiary"].includes(type)?1.8:1.1;
      ctx.stroke();
    }
  }
  ctx.restore();
  ctx.strokeStyle="rgba(216,231,211,.5)";ctx.lineWidth=2;ctx.beginPath();ctx.arc(c,c,size*.493,0,Math.PI*2);ctx.stroke();
  const direction=new THREE.Vector3();camera.getWorldDirection(direction);
  const heading=Math.atan2(direction.x,-direction.z);
  ctx.save();ctx.translate(c,c);ctx.rotate(heading);
  ctx.beginPath();ctx.moveTo(0,-10);ctx.lineTo(7,8);ctx.lineTo(0,5);ctx.lineTo(-7,8);ctx.closePath();
  ctx.fillStyle="#e2edaa";ctx.strokeStyle="#172318";ctx.lineWidth=2;ctx.fill();ctx.stroke();ctx.restore();
}
async function loadRegion(place,name){
  removeRemoteAvatar();
  playerController.stop({restore:false});
  activeGrid=null;$("exploreButton").disabled=true;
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
    setCameraFor(activeGrid);applyLayerVisibility();
    const centreGrid=started.chunk.data.grid;
    $("statElevation").textContent=Number.isFinite(centreGrid.min)&&Number.isFinite(centreGrid.max)?Math.round(centreGrid.min)+"–"+Math.round(centreGrid.max)+" m":"Unavailable";
    $("statBuildings").title="Building footprints are loaded per nearby world sector.";
    $("statTrees").title="Vegetation instances are generated only for nearby rendered sectors.";
    const address=worldStreamer.worldAddress(0,0);
    $("coordinateReadout").title=EARTH_WORLD_ID+" · chunk "+address.chunkX+":"+address.chunkY;
    progress(100,"Shared world "+EARTH_WORLD_ID+" · "+WORLD_RENDER_DISTANCE+" m render radius · sectors stream as the player moves.");
    setStatus("World online");
    $("searchForm").querySelector("button").disabled=false;$("locateButton").disabled=false;$("sampleButton").disabled=false;$("exploreButton").disabled=false;
    toast("World anchored. Nearby sectors are streaming; distant geometry stays unloaded.");
  }catch(error){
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
for(const id of ["layerTerrain","layerRoads","layerBuildings","layerVegetation"])$(id).addEventListener("change",applyLayerVisibility);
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
      const elevation=worldStreamer.sampleHeight(position.x,position.z);
      if(Number.isFinite(elevation)){
        p2pSession.send({type:"state",sequence:++lastP2PSequence,sentAt:Date.now(),name:cleanPlayerName(),lat:address.latitude,lon:address.longitude,elevation,yaw:playerController.player?.rotation.y??playerController.yaw,moving});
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
  }
  drawMiniMap(now,focus);
  updateZoomUi();updateWorldLod();renderer.render(scene,camera);
  fpsFrames++;
  if(now-fpsStart>1600){
    const fps=Math.round(fpsFrames*1000/(now-fpsStart));
    $("fpsReadout").textContent=fps+" FPS";
    $("engineState").textContent="ENGINE ONLINE · "+fps+" FPS";
    if(fps<30){lowFpsSamples++;highFpsSamples=0;if(lowFpsSamples>=2){updateRenderScale(activePixelRatio-.1);lowFpsSamples=0;}}
    else if(fps>52){highFpsSamples++;lowFpsSamples=0;if(highFpsSamples>=3){updateRenderScale(activePixelRatio+.04);highFpsSamples=0;}}
    else{lowFpsSamples=0;highFpsSamples=0;}
    fpsFrames=0;fpsStart=now;
  }
});
async function bootEarthstream(){
  const mobile=matchMedia("(pointer: coarse)").matches;
  document.body.classList.toggle("menu-open",!mobile);
  $("menuToggle").setAttribute("aria-expanded",String(!mobile));
  $("miniMapRange").textContent=(MINI_MAP_RANGE*2)+" M";
  progress(3,"Loading local surface material library…");
  await loadSurfaceTextures(renderer);
  progress(5,"Connecting to streamed Earth sectors…");
  await loadRegion(SAMPLE,SAMPLE.name);
}
bootEarthstream().catch(error=>{
  console.error(error);setStatus("Engine error");progress(0,error.message);toast("Could not initialise the selected region.");
  $("searchForm").querySelector("button").disabled=false;$("locateButton").disabled=false;$("sampleButton").disabled=false;
});
