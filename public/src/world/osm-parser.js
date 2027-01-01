import {geoToLocal} from "../core/geo.js?v=2";
function pointsFrom(element,origin){
  return (element.geometry||[]).filter(p=>Number.isFinite(p.lon)&&Number.isFinite(p.lat)).map(p=>geoToLocal(p.lon,p.lat,origin));
}
function closed(points){if(points.length<4)return false;const a=points[0],b=points[points.length-1];return Math.hypot(a.x-b.x,a.z-b.z)<1;}
export function classifyOSM(elements,origin){
  const roads=[],buildings=[],areas=[],waterways=[],treeNodes=[];
  for(const el of elements||[]){
    const tags=el.tags||{};
    if(el.type==="node"&&tags.natural==="tree"&&Number.isFinite(el.lat)&&Number.isFinite(el.lon)){
      treeNodes.push({...geoToLocal(el.lon,el.lat,origin),species:tags.leaf_type==="needleleaved"?"conifer":"broadleaf",scale:.8});continue;
    }
    if(el.type!=="way")continue;
    const points=pointsFrom(el,origin);if(points.length<2)continue;
    if(tags.highway)roads.push({id:el.id??null,nodeIds:Array.isArray(el.nodeIds)?el.nodeIds:[],junctionPoints:Array.isArray(el.junctions)?el.junctions.map(point=>geoToLocal(point.lon,point.lat,origin)):[],points,type:tags.highway,tags});
    if(tags.waterway)waterways.push({points,tags});
    if(tags.building&&closed(points))buildings.push({id:el.id??null,points,tags});
    const areaType=tags.natural==="wood"||tags.landuse==="forest"?"forest":
      ["scrub","heath"].includes(tags.natural)||tags.landuse==="shrubbery"?"scrub":
      tags.natural==="water"||tags.water==="lake"||tags.waterway==="riverbank"?"water":
      tags.natural==="grassland"||["grass","meadow"].includes(tags.landuse)||["park","garden"].includes(tags.leisure)?"grassland":
      ["orchard","farmland","residential"].includes(tags.landuse)?"land":null;
    if(areaType&&closed(points))areas.push({points,type:areaType,tags});
  }
  return {roads,buildings,areas,waterways,treeNodes};
}
export function polygonCenter(points){
  let x=0,z=0;for(const p of points){x+=p.x;z+=p.z;}return {x:x/points.length,z:z/points.length};
}
