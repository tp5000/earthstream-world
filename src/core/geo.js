const EARTH=6378137;
const WORLD_WIDTH=2*Math.PI*EARTH;
const MAX_MERCATOR_LAT=85.05112878;
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));

export function lonLatToTile(lon,lat,z){
  const n=2**z,s=Math.sin(clamp(lat,-MAX_MERCATOR_LAT,MAX_MERCATOR_LAT)*Math.PI/180);
  return {x:(lon+180)/360*n,y:(.5-Math.log((1+s)/(1-s))/(4*Math.PI))*n};
}
export function tileToLonLat(x,y,z){
  const n=2**z,lon=x/n*360-180,lat=Math.atan(Math.sinh(Math.PI*(1-2*y/n)))*180/Math.PI;
  return {lon,lat};
}

// Earthstream uses one fixed Web-Mercator world coordinate space.
// X is east, Z is south; every device derives identical world/chunk coordinates.
export function geoToWorld(lon,lat){
  const longitude=Number(lon),latitude=clamp(Number(lat),-MAX_MERCATOR_LAT,MAX_MERCATOR_LAT);
  const radians=latitude*Math.PI/180;
  return {x:EARTH*longitude*Math.PI/180,y:EARTH*Math.log(Math.tan(Math.PI/4+radians/2))};
}
export function worldToGeo(x,y){
  const lon=((x/EARTH*180/Math.PI+180)%360+360)%360-180;
  const lat=(2*Math.atan(Math.exp(clamp(y,-Math.PI*EARTH,Math.PI*EARTH)/EARTH))-Math.PI/2)*180/Math.PI;
  return {lon,lat};
}
export function localToGeo(x,z,origin){
  const centre=geoToWorld(origin.lon,origin.lat);
  return worldToGeo(centre.x+x,centre.y-z);
}
export function geoToLocal(lon,lat,origin){
  const point=geoToWorld(lon,lat),centre=geoToWorld(origin.lon,origin.lat);
  let dx=point.x-centre.x;
  if(dx>WORLD_WIDTH/2)dx-=WORLD_WIDTH;
  else if(dx<-WORLD_WIDTH/2)dx+=WORLD_WIDTH;
  return {x:dx,z:centre.y-point.y};
}
export function localBounds(origin,radius){
  const nw=localToGeo(-radius,-radius,origin),se=localToGeo(radius,radius,origin);
  return {west:nw.lon,south:se.lat,east:se.lon,north:nw.lat};
}
export function boundsToMercator(bounds){
  const a=geoToWorld(bounds.west,bounds.south),b=geoToWorld(bounds.east,bounds.north);
  return [a.x,a.y,b.x,b.y];
}
export function formatCoordinate(value,axis){
  return Math.abs(value).toFixed(4)+"° "+(axis==="lat"?(value>=0?"N":"S"):(value>=0?"E":"W"));
}
export function normaliseOrigin(lat,lon){return {lat:clamp(Number(lat),-84.5,84.5),lon:((Number(lon)+180)%360+360)%360-180};}
