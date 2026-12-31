export const access = "public";
export const methods = ["GET"];

const RELEVANT_NATURAL = new Set(["water","wood","scrub","heath","grassland"]);
const RELEVANT_LANDUSE = new Set(["forest","shrubbery","grass","meadow","orchard","farmland","residential"]);
const RELEVANT_LEISURE = new Set(["park","garden"]);

export async function onRequestGet({request, waitUntil}) {
  const incomingUrl = new URL(request.url);
  const rawBounds = String(incomingUrl.searchParams.get("bbox") || "").split(",").map(Number);
  let cacheRequest = request;
  if (rawBounds.length === 4 && rawBounds.every(Number.isFinite)) {
    const [west, south, east, north] = rawBounds;
    const width = east - west, height = north - south;
    if (west >= -180 && east <= 180 && south >= -85 && north <= 85 && width > 0 && height > 0 && width <= .25 && height <= .25 && width * height <= .04) {
      const step = .005;
      const snapped = [
        Math.max(-180, Math.floor(west / step) * step),
        Math.max(-85, Math.floor(south / step) * step),
        Math.min(180, Math.ceil(east / step) * step),
        Math.min(85, Math.ceil(north / step) * step)
      ];
      const snappedWidth = snapped[2] - snapped[0], snappedHeight = snapped[3] - snapped[1];
      if (snappedWidth > 0 && snappedHeight > 0 && snappedWidth <= .25 && snappedHeight <= .25 && snappedWidth * snappedHeight <= .04) {
        incomingUrl.searchParams.set("bbox", snapped.map(value => value.toFixed(5)).join(","));
        cacheRequest = new Request(incomingUrl.toString(), {method:"GET"});
      }
    }
  }
  const cache = globalThis.caches?.default;
  if (cache) {
    try {
      const cached = await cache.match(cacheRequest);
      if (cached) return cached;
    } catch (error) {
      console.warn("OSM cache read failed:", error?.message || error);
    }
  }
  const req={query:Object.fromEntries(new URL(cacheRequest.url).searchParams)};
  const headers = new Headers({"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"});
  const res={statusCode:200,status(n){this.statusCode=n;return this;},json(body){
    if(this.statusCode===200)headers.set("Cache-Control","public, max-age=300, s-maxage=3600, stale-while-revalidate=86400");
    else if(this.statusCode===502)headers.set("Retry-After","60");
    return new Response(JSON.stringify(body),{status:this.statusCode,headers});
  }};
  const raw = String(req.query?.bbox || "");
  const values = raw.split(",").map(Number);
  if (values.length !== 4 || values.some(value => !Number.isFinite(value))) {
    return res.status(400).json({ error: "A valid west,south,east,north bbox is required." });
  }
  const [west, south, east, north] = values;
  const width = east - west, height = north - south;
  if (west < -180 || east > 180 || south < -85 || north > 85 ||
      width <= 0 || height <= 0 || width > .25 || height > .25 || width * height > .04) {
    return res.status(400).json({ error: "The requested map area is outside the supported sector size." });
  }

  const url = "https://api.openstreetmap.org/api/0.6/map?bbox=" +
    [west, south, east, north].join(",");
  let upstream;
  try {
    upstream = await fetch(url, {
      headers: { "Accept": "application/json" },
      signal: AbortSignal.timeout(25000)
    });
  } catch (error) {
    console.warn("OSM map fallback request failed:", error?.message || error);
    return res.status(502).json({ error: "OpenStreetMap map data is temporarily unavailable." });
  }
  if (!upstream.ok) {
    console.warn("OSM map fallback upstream status:", upstream.status);
    return res.status(502).json({ error: "OpenStreetMap map data is temporarily unavailable." });
  }

  let payload;
  try {
    payload = await upstream.json();
  } catch {
    return res.status(502).json({ error: "OpenStreetMap returned an unreadable map response." });
  }

  const elements = Array.isArray(payload.elements) ? payload.elements : [];
  const nodes = new Map();
  for (const element of elements) {
    if (element.type === "node" && Number.isFinite(element.lat) && Number.isFinite(element.lon)) {
      nodes.set(element.id, { lat: element.lat, lon: element.lon });
    }
  }

  const roads=[],buildings=[],trees=[],areas=[],waterways=[];
  const boxWidth=Math.max(1e-9,east-west),boxHeight=Math.max(1e-9,north-south);
  const centreLon=(west+east)*.5,centreLat=(south+north)*.5;
  const distanceToCentre=geometry=>{
    let lon=0,lat=0;for(const point of geometry){lon+=point.lon;lat+=point.lat;}
    lon/=geometry.length;lat/=geometry.length;
    const dx=(lon-centreLon)*111320*Math.cos(centreLat*Math.PI/180),dy=(lat-centreLat)*111320;
    return dx*dx+dy*dy;
  };
  const balancedPick=(items,limit)=>{
    if(items.length<=limit)return items;
    const columns=24,rows=24,buckets=new Map();
    for(const item of items){
      const geometry=item.geometry||[{lon:item.lon,lat:item.lat}];
      let lon=0,lat=0;for(const point of geometry){lon+=point.lon;lat+=point.lat;}
      lon/=geometry.length;lat/=geometry.length;
      const x=Math.max(0,Math.min(columns-1,Math.floor((lon-west)/boxWidth*columns)));
      const y=Math.max(0,Math.min(rows-1,Math.floor((lat-south)/boxHeight*rows)));
      const key=y*columns+x;let bucket=buckets.get(key);if(!bucket)buckets.set(key,bucket=[]);
      bucket.push(item);
    }
    const groups=[...buckets.entries()].sort((a,b)=>a[0]-b[0]).map(([,bucket])=>bucket);
    const picked=[];
    for(let depth=0;picked.length<limit;depth++){
      let added=false;
      for(const bucket of groups){if(bucket[depth]){picked.push(bucket[depth]);added=true;if(picked.length===limit)break;}}
      if(!added)break;
    }
    return picked;
  };
  const roadRank=type=>({
    motorway:0,trunk:1,trunk_link:1,motorway_link:1,
    primary:2,primary_link:2,secondary:2,secondary_link:2,
    tertiary:3,tertiary_link:3,
    residential:4,unclassified:4,living_street:4,
    service:5,track:5,road:5,
    footway:6,pedestrian:6,cycleway:6,bridleway:6,path:6,steps:7
  }[type]??8);
  const roadLayer=road=>{
    const tags=road.tags||{},explicit=Number.parseInt(tags.layer,10);
    if(Number.isFinite(explicit)&&explicit!==0)return explicit;
    if(tags.tunnel&&tags.tunnel!=="no")return -1;
    if(tags.bridge&&tags.bridge!=="no")return 1;
    return Number.isFinite(explicit)?explicit:0;
  };
  for(const element of elements){
    const tags=element.tags||{};
    if(element.type==="node"){
      if(tags.natural==="tree"&&Number.isFinite(element.lat)&&Number.isFinite(element.lon))
        trees.push({type:"node",id:element.id,lat:element.lat,lon:element.lon,tags});
      continue;
    }
    if(element.type!=="way"||!Array.isArray(element.nodes))continue;
    const relevant=!!(tags.highway||tags.building||tags.waterway||
      RELEVANT_NATURAL.has(tags.natural)||RELEVANT_LANDUSE.has(tags.landuse)||RELEVANT_LEISURE.has(tags.leisure));
    if(!relevant)continue;
    const nodePairs=element.nodes.map(id=>({id,point:nodes.get(id)})).filter(item=>item.point);
    const geometry=nodePairs.map(item=>item.point),nodeIds=nodePairs.map(item=>item.id);
    if(geometry.length<2)continue;
    const record={type:"way",id:element.id,tags,geometry,nodeIds};
    if(tags.highway){
      if(roadRank(tags.highway)<8)roads.push(record);
    }else if(tags.building&&geometry.length>=4){
      buildings.push(record);
    }else if(tags.waterway){
      waterways.push(record);
    }else if(RELEVANT_NATURAL.has(tags.natural)||RELEVANT_LANDUSE.has(tags.landuse)||RELEVANT_LEISURE.has(tags.leisure)){
      areas.push(record);
    }
  }

  // Dense-city road selection must preserve junction connectivity. Seed a
  // spatially balanced subset of the main street hierarchy, then expand along
  // shared OSM node IDs so the retained roads keep their connecting ways.
  roads.sort((a,b)=>roadRank(a.tags.highway)-roadRank(b.tags.highway)||
    distanceToCentre(a.geometry)-distanceToCentre(b.geometry));
  const mobileProfile=req.query?.profile==="mobile";
  const maxRoads=mobileProfile?1600:2000;
  const maxBuildings=mobileProfile?850:1200;
  const maxTrees=mobileProfile?320:420;
  const maxAreas=mobileProfile?300:420;
  const maxWaterways=mobileProfile?180:250;

  const roadIndexes=new Map(roads.map((road,index)=>[road,index]));
  const nodeToRoads=new Map();
  const roadNodes=roads.map(road=>{
    const level=roadLayer(road);
    const ids=Array.isArray(road.nodeIds)&&road.nodeIds.length
      ?road.nodeIds.map(id=>"n:"+String(id)+"@"+level)
      :[road.geometry[0],road.geometry[road.geometry.length-1]].map(point=>"p:"+point.lon.toFixed(7)+":"+point.lat.toFixed(7)+"@"+level);
    for(const key of ids){let list=nodeToRoads.get(key);if(!list)nodeToRoads.set(key,list=[]);list.push(roadIndexes.get(road));}
    return ids;
  });
  const seedPool=roads.filter(road=>roadRank(road.tags.highway)<=4);
  const seedBudget=Math.min(maxRoads,Math.max(24,Math.floor(maxRoads*.42)));
  const seeds=balancedPick(seedPool,seedBudget);
  const selected=new Set(),queued=new Set(),queue=[];
  const enqueue=index=>{
    if(selected.has(index)||queued.has(index))return;
    queued.add(index);queue.push(index);
  };
  for(const road of seeds)enqueue(roadIndexes.get(road));
  const expandConnectedNetwork=()=>{
    let cursor=0;
    while(cursor<queue.length&&selected.size<maxRoads){
      const index=queue[cursor++];
      queued.delete(index);
      if(selected.has(index))continue;
      selected.add(index);
      const neighbours=new Set();
      for(const key of roadNodes[index])for(const other of nodeToRoads.get(key)||[]){
        if(!selected.has(other)&&!queued.has(other))neighbours.add(other);
      }
      const ordered=[...neighbours].sort((a,b)=>
        roadRank(roads[a].tags.highway)-roadRank(roads[b].tags.highway)||
        distanceToCentre(roads[a].geometry)-distanceToCentre(roads[b].geometry));
      for(const other of ordered)enqueue(other);
    }
  };
  expandConnectedNetwork();
  // If the first network components do not consume the budget, start another
  // spatially balanced component rather than adding arbitrary unconnected ways.
  if(selected.size<maxRoads){
    const remainingRoads=roads.filter((road,index)=>!selected.has(index)&&roadRank(road.tags.highway)<=5);
    const extraSeeds=balancedPick(remainingRoads,Math.min(maxRoads-selected.size,Math.max(1,Math.floor(maxRoads*.12))));
    for(const road of extraSeeds)enqueue(roadIndexes.get(road));
    expandConnectedNetwork();
  }
  const selectedSourceRoads=roads.filter((road,index)=>selected.has(index));
  // Build junction metadata from the retained ways only. Every shared node
  // remains in the geometry so the renderer can build one common paved hub.
  const selectedNodeWays=new Map();
  for(const road of selectedSourceRoads){
    for(const id of new Set(road.nodeIds||[])){
      const key=String(id)+"@"+roadLayer(road);
      let ways=selectedNodeWays.get(key);
      if(!ways)selectedNodeWays.set(key,ways=new Set());
      ways.add(road);
    }
  }
  const selectedRoads=selectedSourceRoads.map(road=>{
    const junctions=[],seen=new Set(),ids=road.nodeIds||[],geometry=road.geometry||[];
    for(let i=0;i<Math.min(ids.length,geometry.length);i++){
      const nodeId=String(ids[i]),key=nodeId+"@"+roadLayer(road),ways=selectedNodeWays.get(key);
      if(ways&&ways.size>1&&!seen.has(key)){
        seen.add(key);junctions.push({id:ids[i],layer:roadLayer(road),lon:geometry[i].lon,lat:geometry[i].lat});
      }
    }
    return {...road,junctions};
  });
  const selectedBuildings=balancedPick(buildings,maxBuildings);
  const selectedTrees=balancedPick(trees,maxTrees);
  const selectedAreas=balancedPick(areas,maxAreas);
  const selectedWaterways=balancedPick(waterways,maxWaterways);
  const output=[...selectedRoads,...selectedBuildings,...selectedTrees,...selectedAreas,...selectedWaterways];

  const response = res.json({
    elements:output,
    stats:{sourceRoads:roads.length,renderRoads:selectedRoads.length,connectedRoads:selectedRoads.length,sourceBuildings:buildings.length,renderBuildings:selectedBuildings.length,sourceTrees:trees.length,renderTrees:selectedTrees.length},
    source:"© OpenStreetMap contributors",
    attribution:"https://www.openstreetmap.org/copyright"
  });
  if (cache && response.status === 200) {
    const write = cache.put(cacheRequest, response.clone()).catch(error =>
      console.warn("OSM cache write failed:", error?.message || error)
    );
    if (typeof waitUntil === "function") waitUntil(write);
    else await write;
  }
  return response;
}
