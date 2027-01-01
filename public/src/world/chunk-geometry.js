const EPS=1e-7;
function samePoint(a,b){return Math.hypot(a.x-b.x,a.z-b.z)<.02;}
function clipSegment(a,b,half){
  let t0=0,t1=1;const dx=b.x-a.x,dz=b.z-a.z;
  const tests=[[-dx,a.x+half],[dx,half-a.x],[-dz,a.z+half],[dz,half-a.z]];
  for(const [p,q] of tests){
    if(Math.abs(p)<EPS){if(q<0)return null;continue;}
    const t=q/p;
    if(p<0){if(t>t1)return null;if(t>t0)t0=t;}
    else{if(t<t0)return null;if(t<t1)t1=t;}
  }
  return [{x:a.x+dx*t0,z:a.z+dz*t0},{x:a.x+dx*t1,z:a.z+dz*t1}];
}
function clipLine(points,half){
  const output=[];let current=[];
  for(let i=1;i<points.length;i++){
    const segment=clipSegment(points[i-1],points[i],half);
    if(!segment){if(current.length>1)output.push(current);current=[];continue;}
    const [a,b]=segment;
    if(!current.length)current=[a,b];
    else if(samePoint(current[current.length-1],a))current.push(b);
    else{if(current.length>1)output.push(current);current=[a,b];}
    if(Math.hypot(b.x-points[i].x,b.z-points[i].z)>.02){if(current.length>1)output.push(current);current=[];}
  }
  if(current.length>1)output.push(current);
  return output;
}
function clipEdge(points,inside,intersect){
  const output=[];if(!points.length)return output;
  let previous=points[points.length-1],previousInside=inside(previous);
  for(const current of points){
    const currentInside=inside(current);
    if(currentInside){if(!previousInside)output.push(intersect(previous,current));output.push(current);}
    else if(previousInside)output.push(intersect(previous,current));
    previous=current;previousInside=currentInside;
  }
  return output;
}
function clipPolygon(ring,half){
  let points=ring.slice();if(points.length>1&&samePoint(points[0],points[points.length-1]))points.pop();
  points=clipEdge(points,p=>p.x>=-half,(a,b)=>({x:-half,z:a.z+(b.z-a.z)*(-half-a.x)/(b.x-a.x)}));
  points=clipEdge(points,p=>p.x<=half,(a,b)=>({x:half,z:a.z+(b.z-a.z)*(half-a.x)/(b.x-a.x)}));
  points=clipEdge(points,p=>p.z>=-half,(a,b)=>({x:a.x+(b.x-a.x)*(-half-a.z)/(b.z-a.z),z:-half}));
  points=clipEdge(points,p=>p.z<=half,(a,b)=>({x:a.x+(b.x-a.x)*(half-a.z)/(b.z-a.z),z:half}));
  if(points.length<3)return [];
  points.push({...points[0]});return points;
}
function polygonCentre(points){
  const ring=points.length>1&&samePoint(points[0],points[points.length-1])?points.slice(0,-1):points;
  let x=0,z=0;for(const p of ring){x+=p.x;z+=p.z;}
  return {x:x/ring.length,z:z/ring.length};
}
export function clipFeaturesToChunk(classified,half){
  const roads=[];
  for(const road of classified.roads){
    for(const points of clipLine(road.points,half))if(points.length>1)roads.push({...road,points});
  }
  const buildings=classified.buildings.filter(item=>{
    const centre=polygonCentre(item.points);
    return Math.abs(centre.x)<=half&&Math.abs(centre.z)<=half;
  });
  const areas=[];
  for(const item of classified.areas){
    const points=clipPolygon(item.points,half);
    if(points.length>=4)areas.push({...item,points});
  }
  const treeNodes=classified.treeNodes.filter(point=>Math.abs(point.x)<=half&&Math.abs(point.z)<=half);
  const waterways=[];
  for(const item of classified.waterways){
    for(const points of clipLine(item.points,half))if(points.length>1)waterways.push({...item,points});
  }
  return {roads,buildings,areas,treeNodes,waterways};
}
