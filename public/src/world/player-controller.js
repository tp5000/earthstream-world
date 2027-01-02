import * as THREE from "three";
import {createAvatar,updateAvatarPose} from "./avatar.js?v=3";

const PLAYER_RADIUS = 0.42;
const WALK_SPEED=4.2,RUN_SPEED=7.4,JUMP_IMPULSE=6.6,GRAVITY=18.5;
const MAX_MOVE_STEP = 0.4;
const NAV_MAX_DISTANCE = 360;
const NAV_CELL_LIMIT = 118;

class MinHeap{
  constructor(){this.items=[];}
  push(node){
    const a=this.items;a.push(node);let i=a.length-1;
    while(i>0){const parent=(i-1)>>1;if(a[parent].f<=node.f)break;a[i]=a[parent];i=parent;}
    a[i]=node;
  }
  pop(){
    const a=this.items;if(!a.length)return null;
    const first=a[0],last=a.pop();
    if(a.length){let i=0;while(true){let child=i*2+1;if(child>=a.length)break;if(child+1<a.length&&a[child+1].f<a[child].f)child++;if(a[child].f>=last.f)break;a[i]=a[child];i=child;}a[i]=last;}
    return first;
  }
}

function pointSegmentDistance(x,z,a,b){
  const dx=b.x-a.x,dz=b.z-a.z,lenSq=dx*dx+dz*dz;
  if(lenSq<1e-8)return Math.hypot(x-a.x,z-a.z);
  const t=Math.max(0,Math.min(1,((x-a.x)*dx+(z-a.z)*dz)/lenSq));
  return Math.hypot(x-(a.x+t*dx),z-(a.z+t*dz));
}
function pointInPolygon(x,z,points){
  let inside=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[i],b=points[j];
    if(((a.z>z)!==(b.z>z))&&(x<(b.x-a.x)*(z-a.z)/(b.z-a.z)+a.x))inside=!inside;
  }
  return inside;
}
function distanceToFootprint(x,z,points){
  let distance=Infinity;
  for(let i=0;i<points.length;i++)distance=Math.min(distance,pointSegmentDistance(x,z,points[i],points[(i+1)%points.length]));
  return pointInPolygon(x,z,points)?0:distance;
}


export class PlayerController{
  constructor({scene,camera,orbitControls,canvas,onState=()=>{},onNotice=()=>{}}){
    this.scene=scene;this.camera=camera;this.orbitControls=orbitControls;this.canvas=canvas;this.onState=onState;this.onNotice=onNotice;
    this.active=false;this.grid=null;this.terrainMesh=null;this.footprints=[];this.cells=new Map();this.cellSize=32;this.keys=new Set();
    this.player=null;this.position=new THREE.Vector3();this.yaw=.42;this.pitch=.58;this.drag=null;this.moveVector={x:0,y:0};
    this.raycaster=new THREE.Raycaster();this.pointer=new THREE.Vector2();this.path=[];this.pathIndex=0;this.routeLine=null;this.destinationMarker=null;
    this.savedCamera=null;this.elapsed=0;this.lastMove=0;this.characterType="boy";this.runActive=false;this.sitting=false;this.jumpOffset=0;this.jumpVelocity=0;this.attackUntil=0;
    this._down=e=>this.keyDown(e);this._up=e=>this.keyUp(e);this._blur=()=>{this.keys.clear();this.setMoveVector(0,0);this.setRunActive(false);};
    this._pointerDown=e=>this.pointerDown(e);this._pointerMove=e=>this.pointerMove(e);this._pointerUp=e=>this.pointerUp(e);
    window.addEventListener("keydown",this._down);window.addEventListener("keyup",this._up);window.addEventListener("blur",this._blur);
    this.canvas.addEventListener("pointerdown",this._pointerDown);window.addEventListener("pointermove",this._pointerMove);window.addEventListener("pointerup",this._pointerUp);
  }
  setMoveVector(x,y){
    const length=Math.hypot(x,y),scale=length>1?1/length:1;
    this.moveVector={x:x*scale,y:y*scale};
  }
  setRunActive(active){this.runActive=!!active;}
  jump(){
    if(!this.active||this.sitting||this.jumpOffset>.03||this.jumpVelocity>0)return false;
    this.jumpVelocity=JUMP_IMPULSE;return true;
  }
  toggleSit(){
    if(!this.active||this.jumpOffset>.08)return this.sitting;
    this.sitting=!this.sitting;this.keys.clear();this.setMoveVector(0,0);return this.sitting;
  }
  attack(){
    if(!this.active||this.sitting)return false;
    this.attackUntil=performance.now()+460;return true;
  }
  getActionState(){
    return {moving:this.lastMove>.08,running:this.runActive||this.keys.has("ShiftLeft")||this.keys.has("ShiftRight"),jumping:this.jumpOffset>.03,sitting:this.sitting,attacking:performance.now()<this.attackUntil};
  }
  setCharacterType(type){
    const next=type==="girl"?"girl":"boy";if(next===this.characterType)return;
    this.characterType=next;
    if(!this.active||!this.player)return;
    const old=this.player;this.scene.remove(old);
    this.player=createAvatar(next);this.player.position.set(this.position.x,this.position.y+this.jumpOffset,this.position.z);
    this.scene.add(this.player);updateAvatarPose(this.player,this.getActionState(),this.elapsed);
  }
  keyDown(e){
    if(!this.active||["INPUT","TEXTAREA","SELECT"].includes(e.target?.tagName))return;
    const key=e.code;
    if(["KeyW","KeyA","KeyS","KeyD","ArrowUp","ArrowDown","ArrowLeft","ArrowRight","ShiftLeft","ShiftRight"].includes(key)){this.keys.add(key);e.preventDefault();}
    if(key==="Space"){e.preventDefault();this.jump();}
    if(key==="KeyC")this.toggleSit();
    if(key==="KeyF")this.attack();
  }
  keyUp(e){this.keys.delete(e.code);}
  setInput(key,pressed){if(pressed)this.keys.add(key);else this.keys.delete(key);}
  pointerDown(e){
    if(!this.active||e.button!==0)return;
    this.drag={id:e.pointerId,x:e.clientX,y:e.clientY,startX:e.clientX,startY:e.clientY,moved:false};
    this.canvas.setPointerCapture?.(e.pointerId);
  }
  pointerMove(e){
    if(!this.active||!this.drag||e.pointerId!==this.drag.id)return;
    const dx=e.clientX-this.drag.x,dy=e.clientY-this.drag.y;
    if(Math.hypot(e.clientX-this.drag.startX,e.clientY-this.drag.startY)>6)this.drag.moved=true;
    this.drag.x=e.clientX;this.drag.y=e.clientY;
    this.yaw-=dx*.006;this.pitch=Math.max(.08,Math.min(1.48,this.pitch+dy*.005));
  }
  pointerUp(e){
    if(!this.drag||e.pointerId!==this.drag.id)return;
    this.drag=null;
  }
  configure(grid,footprints=[],terrainMesh=null){
    this.grid=grid;this.terrainMesh=terrainMesh;this.footprints=Array.isArray(footprints)?footprints:[];
    this.cells.clear();
    for(const building of this.footprints){
      const points=building.footprint||[];
      if(points.length<3)continue;
      const minX=Math.min(...points.map(p=>p.x))-PLAYER_RADIUS,maxX=Math.max(...points.map(p=>p.x))+PLAYER_RADIUS;
      const minZ=Math.min(...points.map(p=>p.z))-PLAYER_RADIUS,maxZ=Math.max(...points.map(p=>p.z))+PLAYER_RADIUS;
      const entry={points,minX,maxX,minZ,maxZ};
      for(let x=Math.floor(minX/this.cellSize);x<=Math.floor(maxX/this.cellSize);x++){
        for(let z=Math.floor(minZ/this.cellSize);z<=Math.floor(maxZ/this.cellSize);z++){
          const key=x+","+z;let list=this.cells.get(key);if(!list)this.cells.set(key,list=[]);list.push(entry);
        }
      }
    }
  }
  isBlocked(x,z){
    if(!this.grid||Math.hypot(x,z)>this.grid.radius-2||!Number.isFinite(this.groundHeight(x,z)))return true;
    const list=this.cells.get(Math.floor(x/this.cellSize)+","+Math.floor(z/this.cellSize))||[];
    for(const building of list){
      if(x<building.minX||x>building.maxX||z<building.minZ||z>building.maxZ)continue;
      if(distanceToFootprint(x,z,building.points)<PLAYER_RADIUS+.06)return true;
    }
    return false;
  }
  isWalkSegmentClear(a,b){
    const distance=Math.hypot(b.x-a.x,b.z-a.z),steps=Math.max(1,Math.ceil(distance/1.5));
    let previousHeight=this.groundHeight(a.x,a.z),previous={x:a.x,z:a.z};
    for(let i=1;i<=steps;i++){
      const t=i/steps,x=a.x+(b.x-a.x)*t,z=a.z+(b.z-a.z)*t;
      if(this.isBlocked(x,z))return false;
      const height=this.groundHeight(x,z),stepDistance=Math.hypot(x-previous.x,z-previous.z);
      if(stepDistance>.001&&Math.abs(height-previousHeight)/stepDistance>.88)return false;
      previous={x,z};previousHeight=height;
    }
    return true;
  }
  nearestWalkableTarget(x,z){
    if(!this.isBlocked(x,z))return {x,z};
    for(let radius=2;radius<=20;radius+=2){
      let best=null,bestDistance=Infinity;
      for(let i=0;i<24;i++){
        const angle=i/24*Math.PI*2,px=x+Math.cos(angle)*radius,pz=z+Math.sin(angle)*radius;
        if(this.isBlocked(px,pz))continue;
        const distance=Math.hypot(px-x,pz-z);
        if(distance<bestDistance){best={x:px,z:pz};bestDistance=distance;}
      }
      if(best)return best;
    }
    return null;
  }
  findWalkPath(destination){
    const start={x:this.position.x,z:this.position.z},goal=this.nearestWalkableTarget(destination.x,destination.z);
    if(!goal)return null;
    if(Math.hypot(goal.x-start.x,goal.z-start.z)>NAV_MAX_DISTANCE)return null;
    if(this.isWalkSegmentClear(start,goal))return [start,goal];
    const margin=30,radius=this.grid.radius-2;
    const minX=Math.max(-radius,Math.min(start.x,goal.x)-margin),maxX=Math.min(radius,Math.max(start.x,goal.x)+margin);
    const minZ=Math.max(-radius,Math.min(start.z,goal.z)-margin),maxZ=Math.min(radius,Math.max(start.z,goal.z)+margin);
    const cell=Math.max(3,(maxX-minX)/NAV_CELL_LIMIT,(maxZ-minZ)/NAV_CELL_LIMIT);
    const cols=Math.ceil((maxX-minX)/cell)+1,rows=Math.ceil((maxZ-minZ)/cell)+1,total=cols*rows;
    if(total>16000)return null;
    const toIndex=(x,z)=>{
      const ix=Math.max(0,Math.min(cols-1,Math.round((x-minX)/cell)));
      const iz=Math.max(0,Math.min(rows-1,Math.round((z-minZ)/cell)));
      return iz*cols+ix;
    };
    const startIndex=toIndex(start.x,start.z),goalIndex=toIndex(goal.x,goal.z);
    if(startIndex===goalIndex)return null;
    const pointAt=index=>{
      if(index===startIndex)return start;
      if(index===goalIndex)return goal;
      const ix=index%cols,iz=Math.floor(index/cols);
      return {x:minX+ix*cell,z:minZ+iz*cell};
    };
    const gScore=new Float32Array(total);gScore.fill(Infinity);
    const parent=new Int32Array(total);parent.fill(-1);
    const closed=new Uint8Array(total),open=new MinHeap();
    gScore[startIndex]=0;
    open.push({index:startIndex,g:0,f:Math.hypot(goal.x-start.x,goal.z-start.z)});
    let found=false,iterations=0;
    const directions=[[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]];
    while(open.items.length&&iterations++<total*8){
      const current=open.pop(),index=current.index;
      if(closed[index]||current.g>gScore[index]+1e-4)continue;
      if(index===goalIndex){found=true;break;}
      closed[index]=1;
      const from=pointAt(index),ix=index%cols,iz=Math.floor(index/cols);
      for(const [sx,sz] of directions){
        const nx=ix+sx,nz=iz+sz;
        if(nx<0||nz<0||nx>=cols||nz>=rows)continue;
        const nextIndex=nz*cols+nx;if(closed[nextIndex])continue;
        const to=pointAt(nextIndex);
        if(!this.isWalkSegmentClear(from,to))continue;
        const distance=Math.hypot(to.x-from.x,to.z-from.z);
        const grade=Math.abs(this.groundHeight(to.x,to.z)-this.groundHeight(from.x,from.z))/Math.max(.1,distance);
        const nextG=current.g+distance*(1+grade*2.2+grade*grade*2.5);
        if(nextG>=gScore[nextIndex])continue;
        gScore[nextIndex]=nextG;parent[nextIndex]=index;
        const heuristic=Math.hypot(goal.x-to.x,goal.z-to.z);
        open.push({index:nextIndex,g:nextG,f:nextG+heuristic});
      }
    }
    if(!found)return null;
    const indices=[];let cursor=goalIndex;
    while(cursor!==-1){indices.push(cursor);if(cursor===startIndex)break;cursor=parent[cursor];}
    if(indices[indices.length-1]!==startIndex)return null;
    indices.reverse();
    const raw=[start,...indices.slice(1,-1).map(pointAt),goal];
    const smooth=[raw[0]];let anchor=0;
    while(anchor<raw.length-1){
      let next=raw.length-1;
      while(next>anchor+1&&!this.isWalkSegmentClear(raw[anchor],raw[next]))next--;
      smooth.push(raw[next]);anchor=next;
    }
    return smooth;
  }
  setDestinationFromScreen(event){
    if(!this.terrainMesh||!this.active)return;
    const rect=this.canvas.getBoundingClientRect();
    this.pointer.set((event.clientX-rect.left)/rect.width*2-1,-((event.clientY-rect.top)/rect.height)*2+1);
    this.raycaster.setFromCamera(this.pointer,this.camera);
    const hit=this.raycaster.intersectObject(this.terrainMesh,true)[0];
    if(!hit){this.onNotice("Tap an open patch of terrain to set a walking destination.");return;}
    this.setDestination(hit.point.x,hit.point.z);
  }
  setDestination(x,z){
    const destination={x,z};
    const distance=Math.hypot(x-this.position.x,z-this.position.z);
    if(distance<1.5){this.clearNavigation();return;}
    if(distance>NAV_MAX_DISTANCE){this.onNotice("Walking destinations are limited to 360 metres. Choose a closer point.");return;}
    const path=this.findWalkPath(destination);
    if(!path||path.length<2){this.onNotice("No safe walking route found. Try a nearby open area.");return;}
    this.clearNavigation();this.path=path;this.pathIndex=1;
    const linePoints=path.map(point=>new THREE.Vector3(point.x,this.groundHeight(point.x,point.z)+.24,point.z));
    this.routeLine=new THREE.Line(new THREE.BufferGeometry().setFromPoints(linePoints),new THREE.LineBasicMaterial({color:0xb8e68b,transparent:true,opacity:.9,depthWrite:false}));
    this.routeLine.name="player-navigation-route";this.scene.add(this.routeLine);
    const marker=new THREE.Group();marker.name="player-destination-marker";
    const ring=new THREE.Mesh(new THREE.TorusGeometry(.78,.09,6,24),new THREE.MeshBasicMaterial({color:0xb8e68b,transparent:true,opacity:.95}));
    ring.rotation.x=Math.PI/2;ring.position.y=.13;marker.add(ring);
    const beacon=new THREE.Mesh(new THREE.CylinderGeometry(.055,.11,.72,8),new THREE.MeshBasicMaterial({color:0xb8e68b,transparent:true,opacity:.82}));
    beacon.position.y=.48;marker.add(beacon);
    const destinationPoint=path[path.length-1];
    marker.position.set(destinationPoint.x,this.groundHeight(destinationPoint.x,destinationPoint.z)+.04,destinationPoint.z);
    this.destinationMarker=marker;this.scene.add(marker);
    this.onNotice("Route set. The character will follow it; use WASD to take manual control.");
  }
  clearNavigation(){
    this.path=[];this.pathIndex=0;
    if(this.routeLine){this.scene.remove(this.routeLine);this.routeLine.geometry.dispose();this.routeLine.material.dispose();this.routeLine=null;}
    if(this.destinationMarker){this.scene.remove(this.destinationMarker);this.destinationMarker.traverse(object=>{if(object.isMesh){object.geometry.dispose();object.material.dispose();}});this.destinationMarker=null;}
  }
  navigationStep(dt){
    while(this.pathIndex<this.path.length){
      const target=this.path[this.pathIndex],distance=Math.hypot(target.x-this.position.x,target.z-this.position.z);
      if(distance>1.15){
        const step=Math.min(WALK_SPEED*dt,distance),dx=(target.x-this.position.x)/distance*step,dz=(target.z-this.position.z)/distance*step;
        return {dx,dz};
      }
      this.pathIndex++;
    }
    this.clearNavigation();return null;
  }
  rebase(shiftX,shiftZ){
    this.position.x-=shiftX;this.position.z-=shiftZ;
    if(this.player)this.player.position.set(this.position.x,this.position.y+this.jumpOffset,this.position.z);
    if(this.savedCamera){
      this.savedCamera.position.x-=shiftX;this.savedCamera.position.z-=shiftZ;
      this.savedCamera.target.x-=shiftX;this.savedCamera.target.z-=shiftZ;
    }
    this.clearNavigation();
  }
  groundHeight(x,z){
    const y=this.grid?.heightAt(x,z);
    return Number.isFinite(y)?y-(this.grid.base||0):NaN;
  }
  safeSpawn(){
    if(!this.isBlocked(0,0))return {x:0,z:0};
    for(let radius=2;radius<=100;radius+=2){
      const count=Math.max(12,Math.ceil(radius*1.4));
      for(let i=0;i<count;i++){
        const angle=i/count*Math.PI*2,x=Math.cos(angle)*radius,z=Math.sin(angle)*radius;
        if(!this.isBlocked(x,z))return {x,z};
      }
    }
    return null;
  }
  start(grid,footprints=[],terrainMesh=null){
    if(this.active)this.stop();
    this.configure(grid,footprints,terrainMesh||this.terrainMesh);
    this.savedCamera={position:this.camera.position.clone(),target:this.orbitControls.target.clone()};
    const spawn=this.safeSpawn();
    if(!spawn){this.orbitControls.enabled=true;this.savedCamera=null;return false;}
    this.position.set(spawn.x,this.groundHeight(spawn.x,spawn.z),spawn.z);
    this.sitting=false;this.jumpOffset=0;this.jumpVelocity=0;this.runActive=false;this.player=createAvatar(this.characterType);this.player.position.copy(this.position);this.scene.add(this.player);
    this.clearNavigation();
    this.keys.clear();this.active=true;this.orbitControls.enabled=false;
    const cameraDistance=15,horizontal=Math.cos(this.pitch)*cameraDistance;
    this.camera.position.set(this.position.x+Math.sin(this.yaw)*horizontal,this.position.y+Math.sin(this.pitch)*cameraDistance,this.position.z+Math.cos(this.yaw)*horizontal);
    this.camera.lookAt(this.position.x,this.position.y+1.2,this.position.z);
    this.onState(true,{footprints:this.footprints.length,spawn});
    return true;
  }
  stop({restore=true}={}){
    if(!this.active)return;
    this.active=false;this.keys.clear();this.drag=null;this.clearNavigation();
    if(this.player){this.scene.remove(this.player);this.player=null;}
    this.setMoveVector(0,0);this.runActive=false;this.sitting=false;this.jumpOffset=0;this.jumpVelocity=0;
    this.orbitControls.enabled=true;
    if(restore&&this.savedCamera){this.camera.position.copy(this.savedCamera.position);this.orbitControls.target.copy(this.savedCamera.target);this.orbitControls.update();}
    this.savedCamera=null;this.onState(false);
  }
  tryMove(x,z){
    if(this.isBlocked(x,z))return false;
    const oldY=this.position.y,newY=this.groundHeight(x,z),distance=Math.hypot(x-this.position.x,z-this.position.z);
    if(distance>.001&&Math.abs(newY-oldY)/distance>1.05)return false;
    this.position.x=x;this.position.z=z;this.position.y=newY;
    return true;
  }
  update(delta){
    if(!this.active||!this.player||!this.grid)return;
    const dt=Math.min(.05,Math.max(0,delta||0));
    let forward=(this.keys.has("KeyW")||this.keys.has("ArrowUp")?1:0)-(this.keys.has("KeyS")||this.keys.has("ArrowDown")?1:0)-this.moveVector.y;
    let right=(this.keys.has("KeyD")||this.keys.has("ArrowRight")?1:0)-(this.keys.has("KeyA")||this.keys.has("ArrowLeft")?1:0)+this.moveVector.x;
    if(this.sitting){forward=0;right=0;}
    const length=Math.hypot(forward,right);if(length>1){forward/=length;right/=length;}
    const running=this.runActive||this.keys.has("ShiftLeft")||this.keys.has("ShiftRight");
    let dx=0,dz=0,usingRoute=false;
    if(length>.001){
      if(this.path.length)this.clearNavigation();
      const speed=(running?RUN_SPEED:WALK_SPEED)*dt;
      const fx=-Math.sin(this.yaw),fz=-Math.cos(this.yaw),rx=Math.cos(this.yaw),rz=-Math.sin(this.yaw);
      dx=(fx*forward+rx*right)*speed;dz=(fz*forward+rz*right)*speed;
    }else if(!this.sitting&&this.path.length){
      const step=this.navigationStep(dt);
      if(step){dx=step.dx;dz=step.dz;usingRoute=true;}
    }
    if(Math.abs(dx)+Math.abs(dz)>.00001){
      const oldX=this.position.x,oldZ=this.position.z;
      const steps=Math.max(1,Math.ceil(Math.hypot(dx,dz)/MAX_MOVE_STEP));
      const stepX=dx/steps,stepZ=dz/steps;
      for(let i=0;i<steps;i++){
        const x=this.position.x,z=this.position.z;
        if(this.tryMove(x+stepX,z+stepZ))continue;
        if(usingRoute){this.clearNavigation();break;}
        const xMoved=this.tryMove(x+stepX,z);
        if(!xMoved)this.tryMove(x,z+stepZ);
      }
      const actualDx=this.position.x-oldX,actualDz=this.position.z-oldZ;
      const actuallyMoved=Math.hypot(actualDx,actualDz)>.0001;
      this.lastMove=actuallyMoved?Math.min(1,this.lastMove+dt*5):Math.max(0,this.lastMove-dt*5);
      if(actuallyMoved)this.player.rotation.y=Math.atan2(-actualDx,-actualDz);
    }else this.lastMove=Math.max(0,this.lastMove-dt*4);
    if(this.jumpVelocity!==0||this.jumpOffset>0){
      this.jumpVelocity-=GRAVITY*dt;this.jumpOffset+=this.jumpVelocity*dt;
      if(this.jumpOffset<=0){this.jumpOffset=0;this.jumpVelocity=0;}
    }
    this.elapsed+=dt;
    this.player.position.set(this.position.x,this.position.y+this.jumpOffset,this.position.z);
    updateAvatarPose(this.player,{moving:this.lastMove>.08,running,sitting:this.sitting,jumping:this.jumpOffset>.08,attacking:performance.now()<this.attackUntil},this.elapsed);
    const distance=13.2,focusY=this.position.y+this.jumpOffset,horizontal=Math.cos(this.pitch)*distance;
    const desired=new THREE.Vector3(this.position.x+Math.sin(this.yaw)*horizontal,focusY+Math.sin(this.pitch)*distance,this.position.z+Math.cos(this.yaw)*horizontal);
    this.camera.position.lerp(desired,1-Math.exp(-dt*7));
    this.camera.lookAt(this.position.x,focusY+1.18,this.position.z);
    this.orbitControls.target.set(this.position.x,focusY+1.12,this.position.z);
  }
  dispose(){
    this.stop();window.removeEventListener("keydown",this._down);window.removeEventListener("keyup",this._up);window.removeEventListener("blur",this._blur);
    this.canvas.removeEventListener("pointerdown",this._pointerDown);window.removeEventListener("pointermove",this._pointerMove);window.removeEventListener("pointerup",this._pointerUp);
  }
}
