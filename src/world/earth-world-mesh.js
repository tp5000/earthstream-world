// One public Earthstream discovery namespace; trackers exchange SDP only.
const TRACKERS=["wss://tracker.openwebtorrent.com","wss://tracker.webtorrent.dev"];
const INFO="earthstream-earth-v1".padEnd(20,"0").slice(0,20);
const bytes=n=>Array.from(crypto.getRandomValues(new Uint8Array(n)),v=>String.fromCharCode(v)).join("");
const hex=s=>Array.from(s,c=>c.charCodeAt(0).toString(16).padStart(2,"0")).join("");
const ICE=[{urls:"stun:stun.cloudflare.com:3478"},{urls:"stun:stun.l.google.com:19302"}];
const MAX_LINKS=12;
const MAX_PENDING_PER_TRACKER=2;
const ANNOUNCE_INTERVAL=12000;
const HEARTBEAT_INTERVAL=2200;
const PEER_TIMEOUT=8500;
const DISCONNECT_GRACE=4200;
const RELAY_HOPS=1;
const RELAY_FANOUT=2;
const RELAY_FLUSH_MS=80;
const MAX_RELAY_QUEUE=48;
const RELAYABLE_TYPES=new Set(["state","chat","leave"]);
export class EarthWorldMesh{
 constructor({onStatus=()=>{},onMessage=()=>{}}={}){
  this.onStatus=onStatus;this.onMessage=onMessage;this.localPeerId=bytes(20);
  this.links=new Map();this.offers=new Map();this.sockets=new Map();this.trackerStates=new Map();
  this.running=false;this.connected=false;this.peerCount=0;this.name="Player";
  this.announceCount=0;this.trackerMessages=0;this.incomingOffers=0;this.incomingAnswers=0;
  this.incomingPending=new Set();this.connectingPeers=new Set();this.seenMessages=new Map();this.pendingRelayStates=new Map();
  this.packetSequence=0;this.heartbeatTimer=null;this.relayTimer=null;this.lastError="";this.infoHash=INFO;this.locationCell="global";this.pendingLocationCell="";
 }
 roster(){return [...this.links.values()].filter(r=>r.open).map(r=>({name:r.name||"Player"}));}
 report(state,detail=""){
  this.connected=this.peerCount>0;
  const trackerOnline=[...this.trackerStates.values()].filter(item=>item.state==="open").length;
  this.onStatus({state,detail,peerCount:this.peerCount,trackerOnline,trackerCount:TRACKERS.length,
   announceCount:this.announceCount,trackerMessages:this.trackerMessages,incomingOffers:this.incomingOffers,
   incomingAnswers:this.incomingAnswers,lastError:this.lastError});
 }
 trackerSummary(){
  const online=[...this.trackerStates.values()].filter(item=>item.state==="open").length;
  const failed=[...this.trackerStates.values()].filter(item=>(item.state==="error"||!!item.error)).length;
  return "AREA "+this.locationCell+" · TRACKERS "+online+"/"+TRACKERS.length+" · ANNOUNCES "+this.announceCount+" · OFFERS "+this.incomingOffers+(failed?" · "+failed+" BLOCKED":"");
 }
 start(name){
  this.name=String(name||"Player").slice(0,24);if(this.running)return;
  this.running=true;this.report("connecting","Discovering peers in the local Earth area");
  for(const url of TRACKERS)this.connectTracker(url);
  if(this.heartbeatTimer)clearInterval(this.heartbeatTimer);
  this.heartbeatTimer=setInterval(()=>this.heartbeat(),HEARTBEAT_INTERVAL);
  if(this.relayTimer)clearInterval(this.relayTimer);
  this.relayTimer=setInterval(()=>this.flushRelayStates(),RELAY_FLUSH_MS);
 }
 async setLocation(lat,lon){
  lat=Number(lat);lon=Number(lon);
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>85||Math.abs(lon)>180)return false;
  const key=Math.floor(lat*5)+":"+Math.floor(lon*5);
  if(key===this.locationCell||key===this.pendingLocationCell)return false;
  this.pendingLocationCell=key;
  let nextHash;
  try{
   const digest=await crypto.subtle.digest("SHA-1",new TextEncoder().encode("earthstream-local-cell-v2:"+key));
   nextHash=Array.from(new Uint8Array(digest),value=>String.fromCharCode(value)).join("");
  }catch(error){
   this.pendingLocationCell="";this.lastError="Local area discovery could not create its swarm key: "+String(error?.message||error);
   this.report("discovering",this.lastError);return false;
  }
  if(!this.running||this.pendingLocationCell!==key){if(this.pendingLocationCell===key)this.pendingLocationCell="";return false;}
  this.pendingLocationCell="";
  if(nextHash===this.infoHash){this.locationCell=key;return false;}
  if(this.links.size)this.send({type:"leave",peerId:hex(this.localPeerId),name:this.name,reason:"area-change"});
  this.onMessage({type:"area-reset"},{peerId:"",name:""});
  for(const socket of this.sockets.values()){
   socket.onopen=socket.onmessage=socket.onerror=socket.onclose=null;
   try{socket.close();}catch{}
  }
  this.sockets.clear();this.trackerStates.clear();
  for(const r of [...this.links.values()])this.dropPeer(r,"area-change",false);
  for(const offer of this.offers.values())this.dropPeer(offer.r,"area-change",false);
  this.links.clear();this.offers.clear();this.incomingPending.clear();this.connectingPeers.clear();this.pendingRelayStates.clear();
  this.peerCount=0;this.connected=false;this.infoHash=nextHash;this.locationCell=key;
  this.announceCount=0;this.trackerMessages=0;this.incomingOffers=0;this.incomingAnswers=0;
  this.report("discovering","LOCAL AREA "+key+" · CONNECTING NEARBY PEERS");
  for(const url of TRACKERS)this.connectTracker(url);
  return true;
 }
 connectTracker(url){
  if(!this.running)return;let socket;this.trackerStates.set(url,{state:"connecting"});
  try{socket=new WebSocket(url);socket.earthstreamTrackerUrl=url;socket.earthstreamInfoHash=this.infoHash;this.sockets.set(url,socket);}
  catch(error){this.trackerStates.set(url,{state:"error",error:String(error?.message||error)});this.lastError=String(error?.message||error);this.report("discovering",this.trackerSummary());return;}
  socket.onopen=()=>{
   this.trackerStates.set(url,{state:"open"});this.report("discovering",this.trackerSummary());
   this.announce(socket,true).catch(error=>{this.lastError=String(error?.message||error);this.report("discovering",this.trackerSummary());});
  };
  socket.onmessage=e=>{this.signal(socket,e.data).catch(error=>{this.lastError=String(error?.message||error);this.report("discovering",this.trackerSummary());});};
  socket.onerror=()=>{this.trackerStates.set(url,{state:"error",error:"WebSocket connection failed"});this.lastError="WebSocket connection failed: "+url;this.report(this.connected?"connected":"discovering",this.trackerSummary());};
  socket.onclose=event=>{
   const previous=this.trackerStates.get(url);
   this.trackerStates.set(url,{state:"closed",code:event.code,reason:event.reason||"",error:previous?.error||""});
   this.report(this.connected?"connected":"discovering",this.trackerSummary());
   if(this.running&&socket.earthstreamInfoHash===this.infoHash)setTimeout(()=>this.connectTracker(url),15000);
  };
 }
 async announce(socket,initial=false){
  if(!this.running||socket.readyState!==1||socket.earthstreamInfoHash!==this.infoHash)return;
  const offers=[],pendingTotal=this.offers.size;
  const count=Math.max(0,Math.min(MAX_PENDING_PER_TRACKER,MAX_LINKS-this.links.size-pendingTotal-this.incomingPending.size-this.connectingPeers.size));
  const created=await Promise.all(Array.from({length:count},async()=>{
   const id=bytes(20),r=this.makePeer();
   r.channel(r.pc.createDataChannel("earthstream-control",{ordered:true}));
   r.channel(r.pc.createDataChannel("earthstream-state",{ordered:false,maxRetransmits:0}));
   try{
    await r.pc.setLocalDescription(await r.pc.createOffer());await this.waitIce(r.pc);
    if(!this.running||socket.readyState!==1){this.dropPeer(r,"discovery-stopped",false);return null;}
    const offerId=hex(id);this.offers.set(offerId,{r,at:Date.now(),trackerUrl:socket.earthstreamTrackerUrl});
    return {offer_id:id,offer:r.pc.localDescription.toJSON()};
   }catch(error){this.dropPeer(r,"offer-create-failed",false);this.lastError="Offer creation failed: "+String(error?.message||error);return null;}
  }));
  offers.push(...created.filter(Boolean));
  if(socket.readyState===1){
   socket.send(JSON.stringify({action:"announce",info_hash:socket.earthstreamInfoHash,peer_id:this.localPeerId,numwant:offers.length,uploaded:0,downloaded:0,left:1,offers,...(initial?{event:"started"}:{})}));
   this.announceCount++;this.report("discovering",this.trackerSummary());
  }
  setTimeout(()=>{
   for(const [id,o] of this.offers)if(Date.now()-o.at>45000){this.dropPeer(o.r,"offer-expired",false);this.offers.delete(id);}
   if(this.running&&socket.readyState===1&&socket.earthstreamInfoHash===this.infoHash)this.announce(socket);
  },ANNOUNCE_INTERVAL);
 }
 waitIce(pc){
  return new Promise(resolve=>{
   if(pc.iceGatheringState==="complete")return resolve();
   const done=()=>{if(pc.iceGatheringState==="complete"){pc.removeEventListener("icegatheringstatechange",done);resolve();}};
   pc.addEventListener("icegatheringstatechange",done);
   setTimeout(()=>{pc.removeEventListener("icegatheringstatechange",done);resolve();},7000);
  });
 }
 rememberMessage(id){
  if(!id)return false;
  const now=Date.now(),previous=this.seenMessages.get(id);
  if(previous&&now-previous<15000)return false;
  this.seenMessages.set(id,now);
  if(this.seenMessages.size>1800){
   for(const [key,at] of this.seenMessages)if(now-at>15000)this.seenMessages.delete(key);
   while(this.seenMessages.size>1200)this.seenMessages.delete(this.seenMessages.keys().next().value);
  }
  return true;
 }
 makePeer(){
  const pc=new RTCPeerConnection({iceServers:ICE,iceCandidatePoolSize:4,bundlePolicy:"max-bundle"});
  const r={pc,channels:new Map(),open:false,name:"Player",lastSeenAt:Date.now(),createdAt:Date.now(),closed:false,clockOffsetMs:null,clockBestRttMs:Infinity,clockRttMs:null};
  r.channel=c=>{
   r.channels.set(c.label,c);
   c.onopen=()=>{
    r.lastSeenAt=Date.now();
    if(c.label!=="earthstream-control"||r.open||r.closed)return;
    r.open=true;
    if(r.inbound)this.incomingPending.delete(r.id);
    if(r.outbound)this.connectingPeers.delete(r.id);
    this.links.set(r.id,r);this.peerCount=this.links.size;this.report("connected");
    this.send({type:"hello",name:this.name,peerId:hex(this.localPeerId)},r.id);
    this.send({type:"ping",sentAt:Date.now()},r.id);
   };
   c.onclose=()=>{if(c.label==="earthstream-control"&&r.open)this.dropPeer(r,"control-channel-closed",true);};
   c.onmessage=e=>{
    if(typeof e.data!=="string"||e.data.length>12000)return;
    r.lastSeenAt=Date.now();
    try{const packet=JSON.parse(e.data);this.receive(r,packet);}catch{}
   };
  };
  pc.ondatachannel=e=>r.channel(e.channel);
  pc.oniceconnectionstatechange=()=>{
   if(["connected","completed"].includes(pc.iceConnectionState)){
    if(r.disconnectTimer){clearTimeout(r.disconnectTimer);r.disconnectTimer=null;}
   }else if(pc.iceConnectionState==="failed"){
    this.lastError="ICE route failed; this network may require an optional TURN relay.";
    this.dropPeer(r,"ice-failed",true);
   }
  };
  pc.onconnectionstatechange=()=>{
   const state=pc.connectionState;
   if(state==="connected"){
    if(r.disconnectTimer){clearTimeout(r.disconnectTimer);r.disconnectTimer=null;}
    this.report("connecting",this.trackerSummary()+" · WEBRTC CONNECTED");
   }else if(state==="disconnected"){
    if(!r.disconnectTimer)r.disconnectTimer=setTimeout(()=>{
     if(!r.closed&&pc.connectionState==="disconnected")this.dropPeer(r,"connection-timeout",true);
    },DISCONNECT_GRACE);
    this.report("reconnecting",this.trackerSummary()+" · WAITING FOR NETWORK RECOVERY");
   }else if(state==="failed"||state==="closed"){
    if(state==="failed")this.lastError="WebRTC connection failed after tracker discovery; try another network or an optional TURN relay.";
    this.dropPeer(r,state,true);
   }
  };
  return r;
 }
 receive(r,packet){
  if(!packet||typeof packet!=="object"||!["hello","state","chat","leave","ping","pong"].includes(packet.type))return;
  r.lastSeenAt=Date.now();
  if(packet.type==="ping"){
   const remoteReceiveAt=Date.now();
   this.send({type:"pong",ack:Number(packet.sentAt)||0,remoteReceiveAt,remoteSendAt:Date.now()},r.id);
   return;
  }
  if(packet.type==="pong"){
   const t1=Number(packet.ack),t2=Number(packet.remoteReceiveAt),t3=Number(packet.remoteSendAt),t4=Date.now();
   const rtt=t4-t1;
   if([t1,t2,t3,t4].every(Number.isFinite)&&rtt>=0&&rtt<5000){
    const offset=((t2-t1)+(t3-t4))*.5;
    if(!Number.isFinite(r.clockOffsetMs))r.clockOffsetMs=offset;
    else if(rtt<=Math.max(r.clockBestRttMs+90,(Number(r.clockRttMs)||rtt)*1.8+30))r.clockOffsetMs+=Math.max(-4,Math.min(4,(offset-r.clockOffsetMs)*.18));
    r.clockBestRttMs=Math.min(r.clockBestRttMs,rtt);
    r.clockRttMs=rtt*.25+(Number(r.clockRttMs)||rtt)*.75;
   }
   return;
  }
  const sender=packet.__earthstreamSender||{peerId:r.id,name:r.name};
  const originId=String(sender.peerId||r.id);
  const relay=packet.__earthstreamRelay||{messageId:originId+":"+packet.type+":"+(packet.sequence||packet.sentAt||Date.now()),hops:0};
  if(!this.rememberMessage(relay.messageId))return;
  if(packet.type==="hello"&&originId===r.id)r.name=String(sender.name||packet.name||"Player").slice(0,24);
  const directClock=originId===r.id&&Number.isFinite(r.clockOffsetMs)&&Number.isFinite(Number(packet.sentAt));
  const relayedClock=!directClock&&packet.type==="state"&&relay.clockPeerId===r.id&&Number.isFinite(r.clockOffsetMs)&&Number.isFinite(Number(relay.clockWallAtSource));
  const localSentWall=directClock?Number(packet.sentAt)-r.clockOffsetMs:relayedClock?Number(relay.clockWallAtSource)-r.clockOffsetMs:Date.now();
  const meta={peerId:originId,name:String(sender.name||packet.name||r.name||"Player").slice(0,24),directPeerId:r.id,clockSynced:directClock||relayedClock,sampleAt:performance.now()+(localSentWall-Date.now()),rttMs:Number(r.clockRttMs)||0};
  this.onMessage(packet,meta);
  if(packet.type==="state"&&Number(relay.hops||0)<RELAY_HOPS){
   const relayTiming={...relay};
   if(directClock){relayTiming.clockPeerId=hex(this.localPeerId);relayTiming.clockWallAtSource=localSentWall;}
   const previous=this.pendingRelayStates.get(originId);
   const incomingSequence=Number(packet.sequence)||0,previousSequence=Number(previous?.packet?.sequence)||0;
   if(!previous||incomingSequence>=previousSequence)this.pendingRelayStates.set(originId,{packet,fromPeerId:r.id,relay:relayTiming,receivedAt:Date.now()});
   while(this.pendingRelayStates.size>MAX_RELAY_QUEUE)this.pendingRelayStates.delete(this.pendingRelayStates.keys().next().value);
  }else if(RELAYABLE_TYPES.has(packet.type)&&Number(relay.hops||0)<RELAY_HOPS){
   this.relay(packet,r.id,relay);
  }
  if(packet.type==="leave"&&originId===r.id)this.dropPeer(r,"remote-left",false);
 }
 flushRelayStates(){
  if(!this.running||!this.pendingRelayStates.size)return;
  const now=Date.now(),pending=[...this.pendingRelayStates.values()];
  this.pendingRelayStates.clear();
  for(const item of pending){
   // Drop obsolete queued movement. A fresh snapshot will replace it shortly.
   if(now-item.receivedAt>260)continue;
   this.relay(item.packet,item.fromPeerId,item.relay);
  }
 }
 relay(packet,fromPeerId,relay){
  const links=[...this.links.values()].filter(r=>r.open&&!r.closed&&r.id!==fromPeerId&&r.channels.get("earthstream-state")?.readyState==="open"&&r.channels.get("earthstream-control")?.readyState==="open").sort((a,b)=>String(a.id).localeCompare(String(b.id)));
  if(!links.length)return;
  // Keep the forwarding neighbourhood stable for each source player. Using a
  // per-frame message ID here would rotate recipients and create uneven updates.
  const text=String(packet.__earthstreamSender?.peerId||relay.messageId||"");let hash=0;
  for(let i=0;i<text.length;i++)hash=(hash*31+text.charCodeAt(i))>>>0;
  const count=Math.min(RELAY_FANOUT,links.length),start=hash%links.length;
  const forwarded={...packet,__earthstreamRelay:{...relay,hops:Number(relay.hops||0)+1}};
  for(let i=0;i<count;i++)this.send(forwarded,links[(start+i)%links.length].id);
 }
 dropPeer(r,reason="peer-closed",notify=true){
  if(!r||r.closed)return;
  r.closed=true;if(r.disconnectTimer)clearTimeout(r.disconnectTimer);
  const wasOpen=r.open;r.open=false;
  if(r.id){this.links.delete(r.id);this.incomingPending.delete(r.id);this.connectingPeers.delete(r.id);}
  this.peerCount=this.links.size;
  for(const channel of r.channels.values()){
   channel.onopen=channel.onclose=channel.onerror=channel.onmessage=null;
   try{channel.close();}catch{}
  }
  r.channels.clear();
  r.pc.onconnectionstatechange=null;r.pc.oniceconnectionstatechange=null;r.pc.ondatachannel=null;
  try{if(r.pc.connectionState!=="closed")r.pc.close();}catch{}
  if(wasOpen&&notify){const leave={type:"leave",peerId:r.id,name:r.name,reason};this.onMessage(leave,{peerId:r.id,name:r.name,reason});this.send({...leave,__earthstreamSender:{peerId:r.id,name:r.name},__earthstreamRelay:{messageId:r.id+":leave:"+Date.now(),hops:0}});}
  if(wasOpen)this.report(this.connected?"connected":"discovering",this.trackerSummary()+" · PEER "+reason.toUpperCase());
 }
 async signal(socket,raw){
  const m=JSON.parse(raw);
  if(m.failure){this.lastError=String(m.failure);this.trackerStates.set(socket.earthstreamTrackerUrl,{state:"error",error:this.lastError});this.report("discovering",this.trackerSummary());return;}
  if(m.info_hash!==socket.earthstreamInfoHash||socket.earthstreamInfoHash!==this.infoHash)return;
  this.trackerMessages++;
  const tracker=this.trackerStates.get(socket.earthstreamTrackerUrl);if(tracker)tracker.messages=(tracker.messages||0)+1;
  if(m.interval||m.complete!==undefined||m.incomplete!==undefined)this.report("discovering",this.trackerSummary());
  if(!m.peer_id||m.peer_id===this.localPeerId)return;
  const id=hex(m.peer_id);
  if(m.offer&&m.offer_id){
   if(this.links.size+this.incomingPending.size+this.connectingPeers.size>=MAX_LINKS||this.links.has(id)||this.incomingPending.has(id)||this.connectingPeers.has(id))return;
   this.incomingPending.add(id);this.incomingOffers++;this.report("discovering",this.trackerSummary());
   const r=this.makePeer();r.id=id;r.inbound=true;
   try{
    await r.pc.setRemoteDescription(m.offer);await r.pc.setLocalDescription(await r.pc.createAnswer());await this.waitIce(r.pc);
    if(socket.readyState===1){socket.send(JSON.stringify({action:"announce",info_hash:socket.earthstreamInfoHash,peer_id:this.localPeerId,to_peer_id:m.peer_id,offer_id:m.offer_id,answer:r.pc.localDescription.toJSON()}));this.report("connecting",this.trackerSummary()+" · ANSWER SENT");}
   }catch(error){this.incomingPending.delete(id);this.dropPeer(r,"offer-response-failed",false);this.lastError="Offer response failed: "+String(error?.message||error);this.report("discovering",this.trackerSummary());}
   return;
  }
  if(m.answer&&m.offer_id){
   this.incomingAnswers++;const key=hex(m.offer_id),o=this.offers.get(key);
   if(!o){this.report("discovering",this.trackerSummary()+" · UNMATCHED ANSWER");return;}
   this.offers.delete(key);
   if(this.links.size+this.connectingPeers.size>=MAX_LINKS||this.links.has(id)||this.connectingPeers.has(id)){this.dropPeer(o.r,"duplicate-or-full",false);return;}
   o.r.id=id;o.r.outbound=true;this.connectingPeers.add(id);
   try{await o.r.pc.setRemoteDescription(m.answer);this.report("connecting",this.trackerSummary()+" · WEBRTC NEGOTIATING");}
   catch(error){this.connectingPeers.delete(id);this.dropPeer(o.r,"answer-negotiation-failed",false);this.lastError="Answer negotiation failed: "+String(error?.message||error);this.report("discovering",this.trackerSummary());}
  }
 }
 send(packet,target=null){
  if(!packet||typeof packet!=="object")return false;
  const sender=packet.__earthstreamSender||{peerId:hex(this.localPeerId),name:this.name};
  const relay=packet.__earthstreamRelay||{messageId:sender.peerId+":"+packet.type+":"+(packet.sequence??(++this.packetSequence)),hops:0};
  const envelope={...packet,__earthstreamSender:sender,__earthstreamRelay:relay};
  this.rememberMessage(relay.messageId);
  const data=JSON.stringify(envelope);let sent=0;
  for(const r of this.links.values()){
   if(target&&target!==r.id)continue;
   const c=r.channels.get(packet.type==="state"?"earthstream-state":"earthstream-control");
   const limit=packet.type==="state"?2400:160000;
   if(c?.readyState==="open"&&c.bufferedAmount<limit){try{c.send(data);sent++;}catch{}}
  }
  return sent>0;
 }
 heartbeat(){
  if(!this.running)return;
  const now=Date.now();
  for(const r of [...this.links.values()]){
   if(now-(r.lastSeenAt||now)>PEER_TIMEOUT){this.dropPeer(r,"heartbeat-timeout",true);continue;}
   this.send({type:"ping",sentAt:now},r.id);
  }
  for(const [id,o] of this.offers)if(now-o.at>45000){this.dropPeer(o.r,"offer-expired",false);this.offers.delete(id);}
 }
 disconnect(){
  if(!this.running&&this.links.size===0)return;
  this.send({type:"leave",peerId:hex(this.localPeerId),name:this.name,reason:"player-left"});
  this.running=false;if(this.heartbeatTimer){clearInterval(this.heartbeatTimer);this.heartbeatTimer=null;}
  if(this.relayTimer){clearInterval(this.relayTimer);this.relayTimer=null;}this.pendingRelayStates.clear();
  for(const socket of this.sockets.values()){try{socket.close();}catch{}}
  for(const r of [...this.links.values()])this.dropPeer(r,"local-disconnect",false);
  for(const o of this.offers.values())this.dropPeer(o.r,"local-disconnect",false);
  this.links.clear();this.offers.clear();this.incomingPending.clear();this.connectingPeers.clear();
  this.sockets.clear();this.peerCount=0;this.connected=false;this.report("offline","Player left the world.");
 }
}
