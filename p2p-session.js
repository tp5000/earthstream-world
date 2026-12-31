const SIGNAL_VERSION=2;
const MAX_SIGNAL_LENGTH=64000;
const MAX_PACKET_LENGTH=12000;
export const MAX_ROOM_GUESTS=4;
const ICE_SERVERS=[
  {urls:"stun:stun.cloudflare.com:3478"},
  {urls:"stun:stun.l.google.com:19302"},
  {urls:"stun:stun1.l.google.com:19302"}
];

function makeId(){
  return globalThis.crypto?.randomUUID?.()||
    "peer-"+Math.random().toString(36).slice(2,10)+"-"+Date.now().toString(36);
}
function safeName(value){
  return Array.from(String(value||"Player"))
    .filter(char=>char.charCodeAt(0)>=32&&char.charCodeAt(0)!==127)
    .join("").trim().slice(0,24)||"Player";
}
function encodeCode(payload){
  const bytes=new TextEncoder().encode(JSON.stringify(payload));
  let binary="";
  for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
  return btoa(binary).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/g,"");
}
export function decodeSignalCode(code){
  const value=String(code||"").trim();
  if(!value||value.length>MAX_SIGNAL_LENGTH)throw new Error("Connection code is empty or too large.");
  try{
    const base64=value.replace(/-/g,"+").replace(/_/g,"/");
    const binary=atob(base64+"=".repeat((4-base64.length%4)%4));
    const bytes=Uint8Array.from(binary,char=>char.charCodeAt(0));
    const payload=JSON.parse(new TextDecoder().decode(bytes));
    if(payload?.version!==SIGNAL_VERSION||typeof payload.sdp!=="string"||
       payload.sdp.length>46000||!payload.roomId||!payload.invitationId){
      throw new Error("Invalid Earthstream P2P connection code.");
    }
    return payload;
  }catch(error){
    if(error instanceof Error&&error.message.startsWith("Invalid Earthstream"))throw error;
    throw new Error("This connection code is damaged or incomplete.");
  }
}
function waitForIceGathering(peer,timeoutMs=22000){
  if(peer.iceGatheringState==="complete")return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>{
      peer.removeEventListener("icegatheringstatechange",changed);
      reject(new Error("Network route discovery timed out. Try again on a stable connection."));
    },timeoutMs);
    const changed=()=>{
      if(peer.iceGatheringState!=="complete")return;
      clearTimeout(timeout);peer.removeEventListener("icegatheringstatechange",changed);resolve();
    };
    peer.addEventListener("icegatheringstatechange",changed);changed();
  });
}

export class P2PSession{
  constructor({onStatus=()=>{},onMessage=()=>{}}={}){
    this.onStatus=onStatus;this.onMessage=onMessage;
    this.peers=new Map();this.pendingInvites=new Map();
    this.role=null;this.roomId=null;this.localPeerId=makeId();this.localName="Player";
    this.world=null;this.guestSpawnSlot=1;this.inviteCounter=0;this.status="offline";
  }
  get peer(){return this.peers.values().next().value?.pc||null;}
  get channels(){return this.peers.values().next().value?.channels||new Map();}
  get remoteName(){return this.peers.values().next().value?.remoteName||"Player";}
  get connectedPeers(){
    return [...this.peers.values()].filter(record=>
      record.channels.get("earthstream-control")?.readyState==="open"&&
      record.pc.connectionState!=="closed"&&record.pc.connectionState!=="failed");
  }
  get connected(){return this.connectedPeers.length>0;}
  get peerCount(){return this.connectedPeers.length;}
  report(state,detail="",record=null){
    this.status=state;
    this.onStatus({
      state,detail,role:this.role,roomId:this.roomId,connected:this.connected,
      peerCount:this.peerCount,pendingCount:this.pendingInvites.size,
      peerId:record?.id||null,remoteName:record?.remoteName||"",
      remotePeerId:record?.remotePeerId||null,spawnSlot:record?.spawnSlot||1,
      localPeerId:this.localPeerId
    });
  }
  createConnection(role,invitationId,remoteName="Player"){
    if(!("RTCPeerConnection" in globalThis))throw new Error("This browser does not support WebRTC peer connections.");
    const pc=new RTCPeerConnection({iceServers:ICE_SERVERS,iceCandidatePoolSize:4,bundlePolicy:"max-bundle"});
    const record={
      id:invitationId,invitationId,role,pc,channels:new Map(),
      remoteName:safeName(remoteName),remotePeerId:null,spawnSlot:1,
      welcomed:false,createdAt:Date.now()
    };
    this.peers.set(record.id,record);
    pc.onconnectionstatechange=()=>{
      const state=pc.connectionState;
      if(state==="connected"){
        this.handlePeerConnected(record);
      }else if(state==="connecting"){
        this.report("connecting","Negotiating a direct peer route…",record);
      }else if(state==="disconnected"){
        this.report("reconnecting","One peer route was interrupted; waiting for ICE recovery…",record);
      }else if(state==="failed"){
        this.removePeer(record.id,true);
        this.report("failed","A direct peer route failed. This network may require a TURN relay.",record);
      }else if(state==="closed"){
        this.removePeer(record.id,true);
        this.report(this.connected?"connected":"offline","A peer left the room.",record);
      }
    };
    pc.oniceconnectionstatechange=()=>{
      if(pc.iceConnectionState==="failed"){
        this.report("failed","ICE could not find a direct route to this peer.",record);
      }
    };
    pc.ondatachannel=event=>this.attachChannel(record,event.channel);
    return record;
  }
  attachChannel(record,channel){
    if(!record||!channel)return;
    record.channels.set(channel.label,channel);
    channel.onopen=()=>{
      if(channel.label==="earthstream-control")this.handlePeerConnected(record);
    };
    channel.onclose=()=>{
      record.channels.delete(channel.label);
      if(!this.connected)this.report("reconnecting","Peer data channel closed.",record);
    };
    channel.onerror=()=>this.report("reconnecting","Peer data channel reported a network error.",record);
    channel.onmessage=event=>{
      if(typeof event.data!=="string"||event.data.length>MAX_PACKET_LENGTH)return;
      try{
        const packet=JSON.parse(event.data);
        if(!packet||typeof packet!=="object"||typeof packet.type!=="string")return;
        if(!["hello","state","chat","emote","rp-action","ping","pong"].includes(packet.type))return;
        const meta={
          peerId:packet.__earthstreamSender?.peerId||record.remotePeerId||record.id,
          name:packet.__earthstreamSender?.name||record.remoteName,
          role:record.role,roomId:this.roomId
        };
        if(this.role==="host"&&["hello","state","chat","emote","rp-action"].includes(packet.type)){
          const relay={...packet,__earthstreamSender:{
            peerId:record.remotePeerId||record.id,name:record.remoteName
          }};
          this.send(relay,null,record.id);
        }
        this.onMessage(packet,meta);
      }catch{
        // Bad or oversized peer packets are dropped without reaching the render loop.
      }
    };
  }
  handlePeerConnected(record){
    if(!record||record.welcomed||!this.peers.has(record.id))return;
    const control=record.channels.get("earthstream-control");
    if(control?.readyState!=="open")return;
    record.welcomed=true;
    this.report("connected","Direct peer link established.",record);
    if(this.role==="host"){
      this.send({type:"hello",name:this.localName,peerId:this.localPeerId},record.id);
      for(const other of this.connectedPeers){
        if(other.id===record.id)continue;
        this.send({type:"hello",name:other.remoteName,peerId:other.remotePeerId||other.id},record.id);
        this.send({type:"hello",name:record.remoteName,peerId:record.remotePeerId||record.id},other.id);
      }
      this.onMessage({type:"hello",name:record.remoteName,peerId:record.remotePeerId||record.id},{
        peerId:record.remotePeerId||record.id,name:record.remoteName,role:"host",roomId:this.roomId
      });
    }
  }
  async createInvite({world,playerName="Player"}){
    if(this.role==="guest")throw new Error("A guest cannot create host invites. Disconnect before hosting a room.");
    if(!this.role){
      this.role="host";this.roomId=makeId();this.localPeerId=makeId();
      this.localName=safeName(playerName);
      this.world={id:"earthstream-earth-v1",lat:Number(world?.lat),lon:Number(world?.lon),name:String(world?.name||"Earthstream world").slice(0,80)};
      if(!Number.isFinite(this.world.lat)||!Number.isFinite(this.world.lon)||Math.abs(this.world.lat)>85||Math.abs(this.world.lon)>180)throw new Error("Load a valid world location before hosting.");
    }
    if(this.role!=="host"||!this.roomId)throw new Error("Could not create a host room.");
    if(this.peers.size>=MAX_ROOM_GUESTS)throw new Error("This room is full. The host supports up to four guest players.");
    const invitationId=makeId(),record=this.createConnection("host",invitationId,"Guest");
    record.spawnSlot=(this.inviteCounter++%8)+1;
    this.pendingInvites.set(invitationId,record.id);
    try{
      const control=record.pc.createDataChannel("earthstream-control",{ordered:true});
      const state=record.pc.createDataChannel("earthstream-state",{ordered:false,maxRetransmits:0});
      this.attachChannel(record,control);this.attachChannel(record,state);
      this.report("preparing","Preparing a direct invite for another player…",record);
      const offer=await record.pc.createOffer();
      await record.pc.setLocalDescription(offer);
      await waitForIceGathering(record.pc);
      const invite={
        version:SIGNAL_VERSION,type:"earthstream-invite",roomId:this.roomId,
        invitationId,hostPeerId:this.localPeerId,spawnSlot:record.spawnSlot,
        world:this.world,hostName:this.localName,sdp:record.pc.localDescription.sdp
      };
      this.report("invite-ready","Invite ready. Send it to one guest.",record);
      return encodeCode(invite);
    }catch(error){
      this.removePeer(record.id,true);this.pendingInvites.delete(invitationId);
      throw error;
    }
  }
  async joinInvite(code,playerName="Player"){
    if(this.role==="host"&&this.peers.size)throw new Error("A host room cannot join another room. Disconnect first.");
    const invite=decodeSignalCode(code);
    if(invite.type!=="earthstream-invite"||
      !Number.isFinite(invite.world?.lat)||!Number.isFinite(invite.world?.lon)||
      Math.abs(invite.world.lat)>85||Math.abs(invite.world.lon)>180||
      typeof invite.hostPeerId!=="string")throw new Error("This is not a valid Earthstream room invite.");
    this.disconnect();
    this.role="guest";this.roomId=invite.roomId;this.localPeerId=makeId();
    this.localName=safeName(playerName);this.world=invite.world;
    this.guestSpawnSlot=Math.max(1,Math.min(8,Number(invite.spawnSlot)||1));
    const record=this.createConnection("guest",invite.invitationId,invite.hostName);
    record.remotePeerId=invite.hostPeerId;record.spawnSlot=this.guestSpawnSlot;
    this.report("connecting","Joining the host's direct P2P room…",record);
    await record.pc.setRemoteDescription({type:"offer",sdp:invite.sdp});
    const answer=await record.pc.createAnswer();
    await record.pc.setLocalDescription(answer);
    await waitForIceGathering(record.pc);
    const response={
      version:SIGNAL_VERSION,type:"earthstream-answer",roomId:invite.roomId,
      invitationId:invite.invitationId,guestPeerId:this.localPeerId,
      guestName:this.localName,sdp:record.pc.localDescription.sdp
    };
    this.report("answer-ready","Answer ready. Return it to the host.",record);
    return {code:encodeCode(response),world:invite.world,hostName:safeName(invite.hostName),spawnSlot:this.guestSpawnSlot};
  }
  async acceptAnswer(code){
    const answer=decodeSignalCode(code);
    if(answer.type!=="earthstream-answer"||answer.roomId!==this.roomId||this.role!=="host"||
      typeof answer.guestPeerId!=="string")throw new Error("This answer does not match an invite from your current host room.");
    const record=this.peers.get(answer.invitationId);
    if(!record||!this.pendingInvites.has(answer.invitationId))throw new Error("This invite is no longer pending. Create a fresh invite for that player.");
    if(record.pc.signalingState!=="have-local-offer")throw new Error("This invite is no longer waiting for an answer.");
    await record.pc.setRemoteDescription({type:"answer",sdp:answer.sdp});
    record.remoteName=safeName(answer.guestName);
    record.remotePeerId=answer.guestPeerId;
    this.pendingInvites.delete(answer.invitationId);
    this.report("connecting","Answer accepted. Linking another player directly…",record);
    return true;
  }
  send(packet,targetPeerId=null,excludePeerId=null){
    if(!packet||typeof packet!=="object")return false;
    let encoded;
    try{encoded=JSON.stringify(packet);}catch{return false;}
    if(encoded.length>MAX_PACKET_LENGTH)return false;
    const label=packet.type==="state"?"earthstream-state":"earthstream-control";
    let sent=0;
    const targets=targetPeerId
      ?[this.peers.get(targetPeerId)].filter(Boolean)
      :this.connectedPeers.filter(record=>record.id!==excludePeerId);
    for(const record of targets){
      const channel=record.channels.get(label);
      if(!channel||channel.readyState!=="open"||channel.bufferedAmount>(label==="earthstream-state"?48000:160000))continue;
      try{channel.send(encoded);sent++;}catch{}
    }
    return sent>0;
  }
  roster(){
    return this.connectedPeers.map(record=>({
      id:record.remotePeerId||record.id,
      name:record.remoteName,
      role:record.role,
      spawnSlot:record.spawnSlot
    }));
  }
  removePeer(peerId,close=true){
    const record=this.peers.get(peerId);if(!record)return;
    this.peers.delete(peerId);this.pendingInvites.delete(record.invitationId);
    for(const channel of record.channels.values()){
      channel.onopen=channel.onclose=channel.onerror=channel.onmessage=null;
      try{channel.close();}catch{}
    }
    record.channels.clear();
    if(close){
      record.pc.onconnectionstatechange=null;record.pc.oniceconnectionstatechange=null;record.pc.ondatachannel=null;
      try{record.pc.close();}catch{}
    }
  }
  disconnectPeer(peerId){
    const record=this.peers.get(peerId);if(!record)return false;
    this.removePeer(peerId,true);
    this.report(this.connected?"connected":"offline","Peer disconnected.",record);
    return true;
  }
  disconnect(){
    for(const id of [...this.peers.keys()])this.removePeer(id,true);
    this.pendingInvites.clear();this.role=null;this.roomId=null;this.world=null;
    this.localPeerId=makeId();this.guestSpawnSlot=1;this.inviteCounter=0;
    this.report("offline","P2P room disconnected.");
  }
}
