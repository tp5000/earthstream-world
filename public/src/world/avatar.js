import * as THREE from "three";

const HEIGHTS={boy:1.78,girl:1.68};
const templatePromises=new Map();
const SKELETON_NAMES=[
  "Hips","Spine","Chest","Neck","Head",
  "LeftUpperArm","LeftLowerArm","LeftHand",
  "RightUpperArm","RightLowerArm","RightHand",
  "LeftUpperLeg","LeftLowerLeg","LeftFoot",
  "RightUpperLeg","RightLowerLeg","RightFoot"
];
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const mix=(a,b,t)=>a+(b-a)*t;

function makeSkeletonFromReference(reference,heightScale){
  const sourceBones=new Map();
  reference.scene.traverse(node=>{if(node.isBone)sourceBones.set(node.name,node);});
  const cloneBone=(source)=>{
    const bone=new THREE.Bone();
    bone.name=source.name;
    bone.position.copy(source.position).multiplyScalar(heightScale);
    bone.quaternion.copy(source.quaternion);
    bone.scale.copy(source.scale);
    for(const child of source.children)if(child.isBone)bone.add(cloneBone(child));
    return bone;
  };
  const hips=cloneBone(sourceBones.get("Hips"));
  const bones=[];
  hips.traverse(node=>{if(node.isBone)bones.push(node);});
  return {hips,bones,byName:new Map(bones.map(b=>[b.name,b]))};
}
function pairWeights(geo,byName){
  const positions=geo.getAttribute("position"),count=positions.count;
  const skinIndex=new Uint16Array(count*4),skinWeight=new Float32Array(count*4);
  const indexOf=name=>SKELETON_NAMES.indexOf(name);
  const assign=(i,items)=>{
    const sum=items.reduce((n,item)=>n+item[1],0)||1;
    for(let j=0;j<Math.min(4,items.length);j++){
      skinIndex[i*4+j]=indexOf(items[j][0]);
      skinWeight[i*4+j]=items[j][1]/sum;
    }
  };
  for(let i=0;i<count;i++){
    const x=positions.getX(i),y=positions.getY(i),ax=Math.abs(x);
    if(y>1.49){
      const t=clamp((y-1.49)/.13,0,1);
      assign(i,[["Head",.35+.60*t],["Neck",.65-.60*t]]);
    }else if(y<.91&&ax<.21){
      const side=x>=0?"Left":"Right";
      if(y>.52){
        const t=clamp((y-.52)/.29,0,1);
        assign(i,[[side+"UpperLeg",.48+.48*t],["Hips",.52-.40*t]]);
      }else if(y>.18){
        const t=clamp((y-.18)/.34,0,1);
        assign(i,[[side+"LowerLeg",.68+.25*(1-t)],[side+"UpperLeg",.32-.25*(1-t)]]);
      }else{
        assign(i,[[side+"Foot",.78],[side+"LowerLeg",.22]]);
      }
    }else if(ax>.17&&y>.57&&y<1.51){
      const side=x>=0?"Left":"Right";
      if(y>1.20){
        const t=clamp((y-1.20)/.23,0,1);
        assign(i,[[side+"UpperArm",.58+.36*t],["Chest",.42-.36*t]]);
      }else if(y>.91){
        const t=clamp((y-.91)/.29,0,1);
        assign(i,[[side+"LowerArm",.58+.22*(1-t)],[side+"UpperArm",.42-.22*(1-t)]]);
      }else{
        assign(i,[[side+"Hand",.65],[side+"LowerArm",.35]]);
      }
    }else if(y<1.02){
      assign(i,[["Hips",.72],["Spine",.28]]);
    }else if(y<1.25){
      const t=clamp((y-1.02)/.23,0,1);
      assign(i,[["Spine",1-t],["Chest",t]]);
    }else{
      const t=clamp((y-1.25)/.24,0,1);
      assign(i,[["Chest",1-t],["Neck",t]]);
    }
  }
  geo.setAttribute("skinIndex",new THREE.BufferAttribute(skinIndex,4));
  geo.setAttribute("skinWeight",new THREE.BufferAttribute(skinWeight,4));
}
function makeMaleTemplate(gltf,reference){
  let sourceMesh=null;
  gltf.scene.traverse(node=>{if(!sourceMesh&&node.isMesh)sourceMesh=node;});
  if(!sourceMesh)throw new Error("The male character GLB contains no mesh.");
  const geometry=sourceMesh.geometry.clone();
  const bounds=geometry.boundingBox||new THREE.Box3().setFromBufferAttribute(geometry.getAttribute("position"));
  const size=bounds.getSize(new THREE.Vector3());
  const heightScale=HEIGHTS.boy/size.y;
  geometry.translate(-(bounds.min.x+bounds.max.x)*.5,-bounds.min.y,-(bounds.min.z+bounds.max.z)*.5);
  geometry.scale(heightScale,heightScale,heightScale);
  pairWeights(geometry);
  geometry.computeBoundingBox();geometry.computeBoundingSphere();

  const root=new THREE.Group();root.name="realistic-male-rig";
  const rig=makeSkeletonFromReference(reference,heightScale);
  root.add(rig.hips);root.updateMatrixWorld(true);
  const mesh=new THREE.SkinnedMesh(geometry,sourceMesh.material);
  mesh.name="realistic-male-skinned-body";mesh.frustumCulled=false;
  mesh.castShadow=false;mesh.receiveShadow=true;
  root.add(mesh);root.updateMatrixWorld(true);
  const skeleton=new THREE.Skeleton(rig.bones);
  mesh.bind(skeleton,mesh.matrixWorld);
  mesh.normalizeSkinWeights();
  return {scene:root,animations:reference.animations,rigged:true};
}
async function loadTemplate(type){
  if(templatePromises.has(type))return templatePromises.get(type);
  const promise=(async()=>{
    if(type==="girl"){
      const gltf=await loader.loadAsync(ASSETS.girl);
      const scene=gltf.scene;
      scene.name="realistic-female-model";
      scene.traverse(node=>{
        if(node.isMesh){node.frustumCulled=false;node.castShadow=false;node.receiveShadow=true;}
      });
      return {scene,animations:gltf.animations,rigged:true};
    }
    const [gltf,reference]=await Promise.all([
      loader.loadAsync(ASSETS.boy),loadTemplate("girl")
    ]);
    return makeMaleTemplate(gltf,reference);
  })();
  templatePromises.set(type,promise);
  promise.catch(()=>templatePromises.delete(type));
  return promise;
}
function createSitPoseClip(rig){
  const bones=new Map((rig?.bones||[]).map(b=>[b.name,b]));
  const hips=bones.get("Hips");if(!hips)return null;
  const base=hips.position.clone(),times=[0,.32,.72],tracks=[];
  tracks.push(new THREE.VectorKeyframeTrack("Hips.position",times,[
    base.x,base.y,base.z,
    base.x,Math.max(.43,base.y-.40),base.z,
    base.x,Math.max(.43,base.y-.40),base.z
  ]));
  const quaternionTrack=(name,angles)=>{
    const rest=bones.get(name)?.quaternion.clone()||new THREE.Quaternion();
    const values=[];
    for(const [x,y,z] of angles){
      const pose=rest.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(x,y,z)));
      values.push(pose.x,pose.y,pose.z,pose.w);
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(name+".quaternion",times,values));
  };
  quaternionTrack("Spine",[[0,0,0],[-.06,0,0],[-.06,0,0]]);
  quaternionTrack("Chest",[[0,0,0],[-.08,0,0],[-.08,0,0]]);
  quaternionTrack("LeftUpperLeg",[[0,0,0],[1.27,0,0],[1.27,0,0]]);
  quaternionTrack("RightUpperLeg",[[0,0,0],[1.27,0,0],[1.27,0,0]]);
  quaternionTrack("LeftLowerLeg",[[0,0,0],[-1.15,0,0],[-1.15,0,0]]);
  quaternionTrack("RightLowerLeg",[[0,0,0],[-1.15,0,0],[-1.15,0,0]]);
  quaternionTrack("LeftUpperArm",[[0,0,0],[.30,0,-.04],[.30,0,-.04]]);
  quaternionTrack("RightUpperArm",[[0,0,0],[.30,0,.04],[.30,0,.04]]);
  quaternionTrack("LeftLowerArm",[[0,0,0],[-.65,0,0],[-.65,0,0]]);
  quaternionTrack("RightLowerArm",[[0,0,0],[-.65,0,0],[-.65,0,0]]);
  return new THREE.AnimationClip("sit-natural",.72,tracks);
}
function makeFallback(root){
  const cloth=new THREE.MeshStandardMaterial({color:0x596b58,roughness:.88});
  const trousers=new THREE.MeshStandardMaterial({color:0x303a36,roughness:.92});
  const skin=new THREE.MeshStandardMaterial({color:0xb98b70,roughness:.9});
  const dark=new THREE.MeshStandardMaterial({color:0x202522,roughness:.8});
  const add=(geometry,material,x,y,z,sx=1,sy=1,sz=1)=>{
    const mesh=new THREE.Mesh(geometry,material);
    mesh.position.set(x,y,z);mesh.scale.set(sx,sy,sz);mesh.castShadow=false;mesh.receiveShadow=true;root.add(mesh);return mesh;
  };
  const body=add(new THREE.CapsuleGeometry(.22,.52,4,8),cloth,0,1.13,0,1,.92,.62);
  add(new THREE.SphereGeometry(.145,12,10),skin,0,1.62,0,1,1,.92);
  add(new THREE.CylinderGeometry(.045,.055,.42,8),cloth,-.29,1.12,0,1,1,1);
  add(new THREE.CylinderGeometry(.045,.055,.42,8),cloth,.29,1.12,0,1,1,1);
  add(new THREE.CapsuleGeometry(.085,.52,3,6),trousers,-.115,.49,0,.9,1,.9);
  add(new THREE.CapsuleGeometry(.085,.52,3,6),trousers,.115,.49,0,.9,1,.9);
  add(new THREE.BoxGeometry(.10,.10,.20),dark,-.115,.08,.02);
  add(new THREE.BoxGeometry(.10,.10,.20),dark,.115,.08,.02);
  const shadow=new THREE.Mesh(new THREE.CircleGeometry(.34,16),new THREE.MeshBasicMaterial({color:0x141a16,transparent:true,opacity:.14,depthWrite:false}));
  shadow.rotation.x=-Math.PI/2;shadow.position.y=.018;root.add(shadow);
  return {body,shadow};
}
export function createAvatar(type="boy"){
  type=type==="girl"?"girl":"boy";
  const root=new THREE.Group();root.name="earthstream-"+type+"-player";
  root.userData.characterType=type;
  const fallback=makeFallback(root);
  root.userData.fallback=fallback.body;
  root.userData.ready=Promise.resolve(root);
  root.userData.animationsReady=false;
  root.userData.rigged=false;
  return root;
}
function chooseAction(state){
  if(state.sitting)return "sit-natural";
  if(state.jumping)return "jump-2";
  if(state.attacking)return "punch-cross";
  if(state.moving)return state.running?"sprint":"walk";
  return "idle-subtle";
}
function findAction(actions,key){
  const preferred={
    walk:["walk"],run:["sprint","jog"],idle:["idle-subtle"],jump:["jump-2"],
    attack:["punch-cross"],sit:["sit-natural"]
  }[key]||[key];
  for(const name of preferred)if(actions[name])return actions[name];
  return null;
}
export function updateAvatarPose(avatar,state={},time=0){
  const mixer=avatar?.userData?.mixer,actions=avatar?.userData?.actions;
  if(!mixer||!actions)return;
  const last=avatar.userData.animationTime;
  const delta=last===null?0:clamp(time-last,0,.08);
  avatar.userData.animationTime=time;
  const target=chooseAction(state);
  if(target!==avatar.userData.currentAction){
    const key=target==="walk"?"walk":target==="sprint"?"run":target==="idle-subtle"?"idle":target==="jump-2"?"jump":target==="punch-cross"?"attack":"sit";
    const next=findAction(actions,key);
    if(next){
      const previous=actions[avatar.userData.currentAction];
      next.reset();next.enabled=true;next.clampWhenFinished=key==="jump"||key==="attack"||key==="sit";
      next.setLoop(key==="jump"||key==="attack"||key==="sit"?THREE.LoopOnce:THREE.LoopRepeat, key==="jump"||key==="attack"||key==="sit"?1:Infinity);
      next.timeScale=key==="run"?1.0:key==="attack"?1.35:key==="jump"?1.15:1;
      next.play();
      if(previous&&previous!==next)previous.crossFadeTo(next,.20,false);
      else next.fadeIn(.16);
      avatar.userData.currentAction=target;
    }
  }
  mixer.update(delta);
  if(!state.sitting&&avatar.userData.baseHip){
    const hip=avatar.userData.rigBones.find(b=>b.name==="Hips");
    if(hip)hip.position.copy(avatar.userData.baseHip);
  }
  // Distant multiplayer avatars do not need expensive mesh shadow work.
  if(avatar.userData.fallback)avatar.userData.fallback.visible=!!avatar.userData.modelError;
}const HEIGHTS={boy:1.78,girl:1.68};
const loader=new GLTFLoader();
const templatePromises=new Map();
const SKELETON_NAMES=[
  "Hips","Spine","Chest","Neck","Head",
  "LeftUpperArm","LeftLowerArm","LeftHand",
  "RightUpperArm","RightLowerArm","RightHand",
  "LeftUpperLeg","LeftLowerLeg","LeftFoot",
  "RightUpperLeg","RightLowerLeg","RightFoot"
];
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const mix=(a,b,t)=>a+(b-a)*t;

function makeSkeletonFromReference(reference,heightScale){
  const sourceBones=new Map();
  reference.scene.traverse(node=>{if(node.isBone)sourceBones.set(node.name,node);});
  const cloneBone=(source)=>{
    const bone=new THREE.Bone();
    bone.name=source.name;
    bone.position.copy(source.position).multiplyScalar(heightScale);
    bone.quaternion.copy(source.quaternion);
    bone.scale.copy(source.scale);
    for(const child of source.children)if(child.isBone)bone.add(cloneBone(child));
    return bone;
  };
  const hips=cloneBone(sourceBones.get("Hips"));
  const bones=[];
  hips.traverse(node=>{if(node.isBone)bones.push(node);});
  return {hips,bones,byName:new Map(bones.map(b=>[b.name,b]))};
}
function pairWeights(geo,byName){
  const positions=geo.getAttribute("position"),count=positions.count;
  const skinIndex=new Uint16Array(count*4),skinWeight=new Float32Array(count*4);
  const indexOf=name=>SKELETON_NAMES.indexOf(name);
  const assign=(i,items)=>{
    const sum=items.reduce((n,item)=>n+item[1],0)||1;
    for(let j=0;j<Math.min(4,items.length);j++){
      skinIndex[i*4+j]=indexOf(items[j][0]);
      skinWeight[i*4+j]=items[j][1]/sum;
    }
  };
  for(let i=0;i<count;i++){
    const x=positions.getX(i),y=positions.getY(i),ax=Math.abs(x);
    if(y>1.49){
      const t=clamp((y-1.49)/.13,0,1);
      assign(i,[["Head",.35+.60*t],["Neck",.65-.60*t]]);
    }else if(y<.91&&ax<.21){
      const side=x>=0?"Left":"Right";
      if(y>.52){
        const t=clamp((y-.52)/.29,0,1);
        assign(i,[[side+"UpperLeg",.48+.48*t],["Hips",.52-.40*t]]);
      }else if(y>.18){
        const t=clamp((y-.18)/.34,0,1);
        assign(i,[[side+"LowerLeg",.68+.25*(1-t)],[side+"UpperLeg",.32-.25*(1-t)]]);
      }else{
        assign(i,[[side+"Foot",.78],[side+"LowerLeg",.22]]);
      }
    }else if(ax>.17&&y>.57&&y<1.51){
      const side=x>=0?"Left":"Right";
      if(y>1.20){
        const t=clamp((y-1.20)/.23,0,1);
        assign(i,[[side+"UpperArm",.58+.36*t],["Chest",.42-.36*t]]);
      }else if(y>.91){
        const t=clamp((y-.91)/.29,0,1);
        assign(i,[[side+"LowerArm",.58+.22*(1-t)],[side+"UpperArm",.42-.22*(1-t)]]);
      }else{
        assign(i,[[side+"Hand",.65],[side+"LowerArm",.35]]);
      }
    }else if(y<1.02){
      assign(i,[["Hips",.72],["Spine",.28]]);
    }else if(y<1.25){
      const t=clamp((y-1.02)/.23,0,1);
      assign(i,[["Spine",1-t],["Chest",t]]);
    }else{
      const t=clamp((y-1.25)/.24,0,1);
      assign(i,[["Chest",1-t],["Neck",t]]);
    }
  }
  geo.setAttribute("skinIndex",new THREE.BufferAttribute(skinIndex,4));
  geo.setAttribute("skinWeight",new THREE.BufferAttribute(skinWeight,4));
}
function makeMaleTemplate(gltf,reference){
  let sourceMesh=null;
  gltf.scene.traverse(node=>{if(!sourceMesh&&node.isMesh)sourceMesh=node;});
  if(!sourceMesh)throw new Error("The male character GLB contains no mesh.");
  const geometry=sourceMesh.geometry.clone();
  const bounds=geometry.boundingBox||new THREE.Box3().setFromBufferAttribute(geometry.getAttribute("position"));
  const size=bounds.getSize(new THREE.Vector3());
  const heightScale=HEIGHTS.boy/size.y;
  geometry.translate(-(bounds.min.x+bounds.max.x)*.5,-bounds.min.y,-(bounds.min.z+bounds.max.z)*.5);
  geometry.scale(heightScale,heightScale,heightScale);
  pairWeights(geometry);
  geometry.computeBoundingBox();geometry.computeBoundingSphere();

  const root=new THREE.Group();root.name="realistic-male-rig";
  const rig=makeSkeletonFromReference(reference,heightScale);
  root.add(rig.hips);root.updateMatrixWorld(true);
  const mesh=new THREE.SkinnedMesh(geometry,sourceMesh.material);
  mesh.name="realistic-male-skinned-body";mesh.frustumCulled=false;
  mesh.castShadow=false;mesh.receiveShadow=true;
  root.add(mesh);root.updateMatrixWorld(true);
  const skeleton=new THREE.Skeleton(rig.bones);
  mesh.bind(skeleton,mesh.matrixWorld);
  mesh.normalizeSkinWeights();
  return {scene:root,animations:reference.animations,rigged:true};
}
async function loadTemplate(type){
  if(templatePromises.has(type))return templatePromises.get(type);
  const promise=(async()=>{
    if(type==="girl"){
      const gltf=await loader.loadAsync(ASSETS.girl);
      const scene=gltf.scene;
      scene.name="realistic-female-model";
      scene.traverse(node=>{
        if(node.isMesh){node.frustumCulled=false;node.castShadow=false;node.receiveShadow=true;}
      });
      return {scene,animations:gltf.animations,rigged:true};
    }
    const [gltf,reference]=await Promise.all([
      loader.loadAsync(ASSETS.boy),loadTemplate("girl")
    ]);
    return makeMaleTemplate(gltf,reference);
  })();
  templatePromises.set(type,promise);
  promise.catch(()=>templatePromises.delete(type));
  return promise;
}
function createSitPoseClip(rig){
  const bones=new Map((rig?.bones||[]).map(b=>[b.name,b]));
  const hips=bones.get("Hips");if(!hips)return null;
  const base=hips.position.clone(),times=[0,.32,.72],tracks=[];
  tracks.push(new THREE.VectorKeyframeTrack("Hips.position",times,[
    base.x,base.y,base.z,
    base.x,Math.max(.43,base.y-.40),base.z,
    base.x,Math.max(.43,base.y-.40),base.z
  ]));
  const quaternionTrack=(name,angles)=>{
    const rest=bones.get(name)?.quaternion.clone()||new THREE.Quaternion();
    const values=[];
    for(const [x,y,z] of angles){
      const pose=rest.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(x,y,z)));
      values.push(pose.x,pose.y,pose.z,pose.w);
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(name+".quaternion",times,values));
  };
  quaternionTrack("Spine",[[0,0,0],[-.06,0,0],[-.06,0,0]]);
  quaternionTrack("Chest",[[0,0,0],[-.08,0,0],[-.08,0,0]]);
  quaternionTrack("LeftUpperLeg",[[0,0,0],[1.27,0,0],[1.27,0,0]]);
  quaternionTrack("RightUpperLeg",[[0,0,0],[1.27,0,0],[1.27,0,0]]);
  quaternionTrack("LeftLowerLeg",[[0,0,0],[-1.15,0,0],[-1.15,0,0]]);
  quaternionTrack("RightLowerLeg",[[0,0,0],[-1.15,0,0],[-1.15,0,0]]);
  quaternionTrack("LeftUpperArm",[[0,0,0],[.30,0,-.04],[.30,0,-.04]]);
  quaternionTrack("RightUpperArm",[[0,0,0],[.30,0,.04],[.30,0,.04]]);
  quaternionTrack("LeftLowerArm",[[0,0,0],[-.65,0,0],[-.65,0,0]]);
  quaternionTrack("RightLowerArm",[[0,0,0],[-.65,0,0],[-.65,0,0]]);
  return new THREE.AnimationClip("sit-natural",.72,tracks);
}
function makeFallback(root){
  const material=new THREE.MeshStandardMaterial({color:0x66745f,roughness:.95});
  const body=new THREE.Mesh(new THREE.CapsuleGeometry(.22,.60,3,7),material);
  body.position.y=1.10;body.visible=false;root.add(body);
  const shadow=new THREE.Mesh(new THREE.CircleGeometry(.34,16),new THREE.MeshBasicMaterial({color:0x141a16,transparent:true,opacity:.14,depthWrite:false}));
  shadow.rotation.x=-Math.PI/2;shadow.position.y=.018;root.add(shadow);
  return {body,shadow};
}
export function createAvatar(type="boy"){
  type=type==="girl"?"girl":"boy";
  const root=new THREE.Group();root.name="earthstream-"+type+"-player";
  root.userData.characterType=type;
  const fallback=makeFallback(root);
  root.userData.fallback=fallback.body;
  root.userData.ready=loadTemplate(type).then(template=>{
    const model=cloneSkeleton(template.scene);
    model.name=type==="girl"?"realistic-female-model":"realistic-male-model";
    root.add(model);fallback.body.visible=false;
    const mixer=new THREE.AnimationMixer(model),actions={};
    const clips=template.animations||[];
    for(const clip of clips)actions[clip.name]=mixer.clipAction(clip);
    const rigBones=[];model.traverse(node=>{if(node.isBone)rigBones.push(node);});
    const sitClip=createSitPoseClip({bones:rigBones});
    if(sitClip)actions[sitClip.name]=mixer.clipAction(sitClip);
    root.userData.mixer=mixer;
    root.userData.actions=actions;
    root.userData.rigBones=rigBones;
    root.userData.baseHip=rigBones.find(b=>b.name==="Hips")?.position.clone()||null;
    root.userData.currentAction=null;
    root.userData.animationTime=null;
    root.userData.animationsReady=true;
    root.userData.rigged=true;
    return root;
  }).catch(error=>{
    console.error("Character model failed to load:",type,error);
    fallback.body.visible=true;
    root.userData.modelError=String(error?.message||error);
    return root;
  });
  return root;
}
function chooseAction(state){
  if(state.sitting)return "sit-natural";
  if(state.jumping)return "jump-2";
  if(state.attacking)return "punch-cross";
  if(state.moving)return state.running?"sprint":"walk";
  return "idle-subtle";
}
function findAction(actions,key){
  const preferred={
    walk:["walk"],run:["sprint","jog"],idle:["idle-subtle"],jump:["jump-2"],
    attack:["punch-cross"],sit:["sit-natural"]
  }[key]||[key];
  for(const name of preferred)if(actions[name])return actions[name];
  return null;
}
export function updateAvatarPose(avatar,state={},time=0){
  const mixer=avatar?.userData?.mixer,actions=avatar?.userData?.actions;
  if(!mixer||!actions)return;
  const last=avatar.userData.animationTime;
  const delta=last===null?0:clamp(time-last,0,.08);
  avatar.userData.animationTime=time;
  const target=chooseAction(state);
  if(target!==avatar.userData.currentAction){
    const key=target==="walk"?"walk":target==="sprint"?"run":target==="idle-subtle"?"idle":target==="jump-2"?"jump":target==="punch-cross"?"attack":"sit";
    const next=findAction(actions,key);
    if(next){
      const previous=actions[avatar.userData.currentAction];
      next.reset();next.enabled=true;next.clampWhenFinished=key==="jump"||key==="attack"||key==="sit";
      next.setLoop(key==="jump"||key==="attack"||key==="sit"?THREE.LoopOnce:THREE.LoopRepeat, key==="jump"||key==="attack"||key==="sit"?1:Infinity);
      next.timeScale=key==="run"?1.0:key==="attack"?1.35:key==="jump"?1.15:1;
      next.play();
      if(previous&&previous!==next)previous.crossFadeTo(next,.20,false);
      else next.fadeIn(.16);
      avatar.userData.currentAction=target;
    }
  }
  mixer.update(delta);
  if(!state.sitting&&avatar.userData.baseHip){
    const hip=avatar.userData.rigBones.find(b=>b.name==="Hips");
    if(hip)hip.position.copy(avatar.userData.baseHip);
  }
  // Distant multiplayer avatars do not need expensive mesh shadow work.
  if(avatar.userData.fallback)avatar.userData.fallback.visible=!!avatar.userData.modelError;
}
