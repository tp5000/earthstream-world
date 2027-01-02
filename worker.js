// EarthStream world-data pipeline bundle 2027-01-02: OSM + size-bounded Microsoft footprints + Copernicus DEM.

const MICROSOFT_BUILDINGS_RELEASE = "2026-11-12";
const MICROSOFT_BUILDINGS_INDEX = "https://bfppub.blob.core.windows.net/%24web/" +
  MICROSOFT_BUILDINGS_RELEASE + "/dataset-links.csv";
let microsoftBuildingsIndexCache = null;
let microsoftBuildingsIndexTask = null;

function parseCsvRecord(line) {
  const values = [];
  let value = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) {
      values.push(value); value = "";
    } else value += char;
  }
  values.push(value);
  return values;
}
async function getMicrosoftBuildingsIndex() {
  if (microsoftBuildingsIndexCache) return microsoftBuildingsIndexCache;
  if (!microsoftBuildingsIndexTask) {
    microsoftBuildingsIndexTask = (async () => {
      const response = await fetch(MICROSOFT_BUILDINGS_INDEX, {
        headers: { "Accept": "text/csv" },
        signal: AbortSignal.timeout(18000)
      });
      if (!response.ok) throw new Error("Microsoft building index returned " + response.status);
      const csv = await response.text();
      const lines = csv.split(/\r?\n/).filter(Boolean);
      const rows = [];
      // Microsoft's published index is headerless: Location, QuadKey, Url, Size, Date.
      for (const line of lines) {
        const values = parseCsvRecord(line);
        const quadKey = String(values[1] || "").trim();
        const fileUrl = String(values[2] || "").trim();
        const sizeLabel = String(values[3] || "").trim().toUpperCase();
        const sizeMatch = sizeLabel.match(/^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)$/);
        if (!sizeMatch) continue;
        const sizeMultiplier = { B: 1, KB: 1024, MB: 1024 * 1024, GB: 1024 * 1024 * 1024 }[sizeMatch[2]];
        const sizeBytes = Math.round(Number(sizeMatch[1]) * sizeMultiplier);
        if (/^[0-3]{9}$/.test(quadKey) &&
            fileUrl.startsWith("https://bfppub.z5.web.core.windows.net/2026-11-12/") &&
            fileUrl.endsWith(".csv.gz")) {
          rows.push({ quadKey, url: fileUrl, location: String(values[0] || ""), size: sizeLabel, sizeBytes });
        }
      }
      microsoftBuildingsIndexCache = rows;
      return rows;
    })().finally(() => { microsoftBuildingsIndexTask = null; });
  }
  return microsoftBuildingsIndexTask;
}
function longitudeTile(lon, zoom) {
  const count = 2 ** zoom;
  return Math.max(0, Math.min(count - 1, Math.floor((lon + 180) / 360 * count)));
}
function latitudeTile(lat, zoom) {
  const count = 2 ** zoom;
  const bounded = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const radians = bounded * Math.PI / 180;
  const y = (1 - Math.asinh(Math.tan(radians)) / Math.PI) * .5 * count;
  return Math.max(0, Math.min(count - 1, Math.floor(y)));
}
function tileQuadKey(x, y, zoom) {
  let key = "";
  for (let level = zoom; level > 0; level--) {
    let digit = 0;
    const mask = 1 << (level - 1);
    if (x & mask) digit++;
    if (y & mask) digit += 2;
    key += String(digit);
  }
  return key;
}
function microsoftQuadKeysForBounds(west, south, east, north) {
  const zoom = 9, count = 2 ** zoom, keys = new Set();
  let x0 = longitudeTile(west, zoom), x1 = longitudeTile(east, zoom);
  const y0 = latitudeTile(north, zoom), y1 = latitudeTile(south, zoom);
  if (x1 < x0) x1 += count;
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    keys.add(tileQuadKey(((x % count) + count) % count, y, zoom));
  }
  return keys;
}
async function microsoftBuildingsIndex(request) {
  const raw = String(new URL(request.url).searchParams.get("bbox") || "");
  const values = raw.split(",").map(Number);
  if (values.length !== 4 || values.some(value => !Number.isFinite(value))) {
    return json({ error: "A valid west,south,east,north bbox is required." }, 400);
  }
  const [west, south, east, north] = values;
  if (west < -180 || east > 180 || south < -85 || north > 85 ||
      east <= west || north <= south || east - west > .25 || north - south > .25) {
    return json({ error: "The requested Microsoft building sector is outside supported bounds." }, 400);
  }
  try {
    const keys = microsoftQuadKeysForBounds(west, south, east, north);
    const rows = await getMicrosoftBuildingsIndex();
    const selected = new Map();
    for (const row of rows) {
      if (!keys.has(row.quadKey)) continue;
      selected.set(row.url, row);
    }
    const mobileProfile = new URL(request.url).searchParams.get("profile") === "mobile";
    // Avoid downloading very large gzip parts on handheld devices. These
    // are optional supplements; OSM remains the authoritative map fallback.
    const maximumFileBytes = (mobileProfile ? 12 : 32) * 1024 * 1024;
    const files = [...selected.values()]
      .filter(row => row.sizeBytes > 0 && row.sizeBytes <= maximumFileBytes)
      .slice(0, 8);
    return new Response(JSON.stringify({
      release: MICROSOFT_BUILDINGS_RELEASE,
      files,
      source: "Microsoft Global ML Building Footprints",
      license: "CDLA-Permissive-2.0",
      attribution: "https://github.com/microsoft/GlobalMLBuildingFootprints"
    }), { headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=21600",
      "X-Content-Type-Options": "nosniff"
    }});
  } catch (error) {
    console.warn("Microsoft building index unavailable:", error?.message || error);
    return json({ error: "Microsoft building index is temporarily unavailable." }, 502);
  }
}

async function copernicusDemTile(request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "Method not allowed." }, 405);
  }
  const tile = new URL(request.url).searchParams.get("tile") || "";
  if (!/^[NS]\d{2}_00_[EW]\d{3}_00$/.test(tile)) {
    return json({ error: "A valid Copernicus GLO-30 tile key is required." }, 400);
  }
  const folder = "Copernicus_DSM_COG_10_" + tile + "_DEM";
  const target = "https://copernicus-dem-30m.s3.eu-central-1.amazonaws.com/" +
    folder + "/" + folder + ".tif";
  const headers = new Headers();
  const range = request.headers.get("Range");
  if (range) headers.set("Range", range);
  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers,
      signal: AbortSignal.timeout(25000)
    });
    if (!upstream.ok && upstream.status !== 206) {
      return json({ error: "Copernicus DEM tile returned " + upstream.status, tile }, upstream.status === 404 ? 404 : 502);
    }
    const responseHeaders = new Headers({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "Accept-Ranges, Content-Range, Content-Length, ETag, Last-Modified",
      "Cache-Control": "public, max-age=2592000",
      "X-Content-Type-Options": "nosniff"
    });
    for (const name of ["Accept-Ranges", "Content-Range", "Content-Length", "ETag", "Last-Modified", "Content-Type"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    return new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders
    });
  } catch (error) {
    console.warn("Copernicus DEM tile unavailable:", tile, error?.message || error);
    return json({ error: "Copernicus DEM tile is temporarily unavailable.", tile }, 502);
  }
}

async function microsoftBuildingsTile(request) {
  const raw = new URL(request.url).searchParams.get("url");
  let target;
  try { target = new URL(raw || ""); } catch { return json({ error: "A valid Microsoft tile URL is required." }, 400); }
  const validPath = target.pathname.includes("/2026-11-12/");
  if (target.protocol !== "https:" || target.hostname !== "bfppub.z5.web.core.windows.net" || !validPath) {
    return json({ error: "Only the pinned Microsoft 2026-11-12 public dataset is allowed." }, 403);
  }
  try {
    const upstream = await fetch(target.toString(), {
      headers: { "Accept": "application/octet-stream" },
      signal: AbortSignal.timeout(22000)
    });
    if (!upstream.ok) return json({ error: "Microsoft building tile returned " + upstream.status }, 502);
    const headers = new Headers({
      "Content-Type": "application/gzip",
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff"
    });
    const length = Number(upstream.headers.get("Content-Length") || 0);
    if (length) headers.set("Content-Length", String(length));
    return new Response(upstream.body, { status: 200, headers });
  } catch (error) {
    console.warn("Microsoft building tile unavailable:", error?.message || error);
    return json({ error: "Microsoft building tile is temporarily unavailable." }, 502);
  }
}

const RELEVANT_NATURAL = new Set(["water","wood","scrub","heath","grassland"]);
const RELEVANT_LANDUSE = new Set(["forest","shrubbery","grass","meadow","orchard","farmland","residential"]);
const RELEVANT_LEISURE = new Set(["park","garden"]);

async function osmRegion(req, res) {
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
      timeout_ms: 25000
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
  // Build the motor-vehicle network first. Do not let dense sidewalk/path
  // meshes consume the vehicle-road budget in cities.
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
        if(selected.has(other)||queued.has(other))continue;
        if(roadRank(roads[other].tags.highway)<=5)neighbours.add(other);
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

  // Preserve pedestrian-only networks too: village lanes, sidewalks, park
  // walks, cycleways, bridleways and mountain trails are frequently not
  // connected to a vehicle-road centreline.
  const maxPaths=mobileProfile?420:640;
  const pathPool=roads.filter((road,index)=>!selected.has(index)&&roadRank(road.tags.highway)>=6&&roadRank(road.tags.highway)<=7);
  const pathSeeds=balancedPick(pathPool,Math.min(maxPaths,Math.max(20,Math.floor(maxPaths*.35))));
  const selectedPaths=new Set(),queuedPaths=new Set(),pathQueue=[];
  const enqueuePath=index=>{
    if(selected.has(index)||selectedPaths.has(index)||queuedPaths.has(index))return;
    queuedPaths.add(index);pathQueue.push(index);
  };
  for(const road of pathSeeds)enqueuePath(roadIndexes.get(road));
  let pathCursor=0;
  while(pathCursor<pathQueue.length&&selectedPaths.size<maxPaths){
    const index=pathQueue[pathCursor++];
    queuedPaths.delete(index);
    if(selected.has(index)||selectedPaths.has(index))continue;
    selectedPaths.add(index);
    const neighbours=new Set();
    for(const key of roadNodes[index])for(const other of nodeToRoads.get(key)||[]){
      if(selected.has(other)||selectedPaths.has(other)||queuedPaths.has(other))continue;
      const rank=roadRank(roads[other].tags.highway);
      if(rank>=6&&rank<=7)neighbours.add(other);
    }
    const ordered=[...neighbours].sort((a,b)=>
      roadRank(roads[a].tags.highway)-roadRank(roads[b].tags.highway)||
      distanceToCentre(roads[a].geometry)-distanceToCentre(roads[b].geometry));
    for(const other of ordered)enqueuePath(other);
  }
  const selectedSourceRoads=roads.filter((road,index)=>selected.has(index)||selectedPaths.has(index));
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

  return res.json({
    elements:output,
    stats:{sourceRoads:roads.length,renderRoads:selectedRoads.length,connectedRoads:selected.size,renderPaths:selectedPaths.size,sourceBuildings:buildings.length,renderBuildings:selectedBuildings.length,sourceTrees:trees.length,renderTrees:trees.length},
    source:"© OpenStreetMap contributors",
    attribution:"https://www.openstreetmap.org/copyright"
  });
}



async function sentinelSearch(request) {
  if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
  const raw = String(new URL(request.url).searchParams.get("bbox") || "");
  const bbox = raw.split(",").map(Number);
  if (bbox.length !== 4 || bbox.some(value => !Number.isFinite(value))) {
    return json({ error: "A valid west,south,east,north bbox is required." }, 400);
  }
  const [west, south, east, north] = bbox;
  if (west < -180 || east > 180 || south < -85 || north > 85 ||
      east <= west || north <= south || east - west > .35 || north - south > .35) {
    return json({ error: "The requested Sentinel-2 scene area is outside the supported sector size." }, 400);
  }
  const endpoint = "https://earth-search.aws.element84.com/v1/search";
  const search = async (collection, cloudLimit) => {
    const body = {
      collections: [collection],
      bbox,
      datetime: "2024-01-01T00:00:00Z/..",
      limit: 30,
      query: { "eo:cloud_cover": { lt: cloudLimit } }
    };
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/geo+json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(18000)
    });
    if (!response.ok) throw new Error("Earth Search returned " + response.status);
    return response.json();
  };
  try {
    let catalogue;
    try {
      catalogue = await search("sentinel-2-c1-l2a", 45);
    } catch (error) {
      console.info("Sentinel-2 Collection 1 search fallback:", error?.message || error);
      catalogue = await search("sentinel-2-l2a", 45);
    }
    let items = (catalogue.features || []).filter(item => {
      const cloud = Number(item.properties?.["eo:cloud_cover"]);
      const visual = item.assets?.visual || item.assets?.true_color || item.assets?.["true-color"];
      return visual?.href && Number.isFinite(cloud) && cloud <= 45;
    });
    items.sort((a, b) => {
      const date = String(b.properties?.datetime || "").localeCompare(String(a.properties?.datetime || ""));
      return date || Number(a.properties?.["eo:cloud_cover"] || 100) - Number(b.properties?.["eo:cloud_cover"] || 100);
    });
    const selected = items.slice(0, 4).map(item => {
      const asset = item.assets?.visual || item.assets?.true_color || item.assets?.["true-color"];
      return {
        id: item.id,
        datetime: item.properties?.datetime || null,
        cloudCover: Number(item.properties?.["eo:cloud_cover"]),
        epsg: Number(item.properties?.["proj:epsg"] || item.properties?.["proj:code"]?.replace?.("EPSG:", "")),
        bbox: item.bbox || null,
        asset: { href: asset.href, type: asset.type || "image/tiff; application=geotiff" }
      };
    });
    return new Response(JSON.stringify({
      source: "Copernicus Sentinel-2 L2A via Element84 Earth Search",
      license: "Copernicus Sentinel data: free, full and open access",
      attribution: "Contains modified Copernicus Sentinel data",
      items: selected
    }), { headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff"
    }});
  } catch (error) {
    console.warn("Sentinel-2 scene search unavailable:", error?.message || error);
    return json({ error: "Sentinel-2 scene search is temporarily unavailable." }, 502);
  }
}

async function sentinelCog(request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "Method not allowed." }, 405);
  }
  const raw = new URL(request.url).searchParams.get("url") || "";
  let target;
  try { target = new URL(raw); } catch { return json({ error: "A valid Sentinel-2 COG URL is required." }, 400); }
  const allowedHosts = new Set([
    "e84-earth-search-sentinel-data.s3.us-west-2.amazonaws.com",
    "sentinel-cogs.s3.us-west-2.amazonaws.com"
  ]);
  if (target.protocol !== "https:" || !allowedHosts.has(target.hostname) ||
      !/sentinel/i.test(target.pathname) || !/\.tiff?$/i.test(target.pathname)) {
    return json({ error: "Only public Sentinel-2 Cloud-Optimized GeoTIFF assets are allowed." }, 403);
  }
  try {
    const headers = new Headers();
    const range = request.headers.get("Range");
    if (range) headers.set("Range", range);
    const upstream = await fetch(target.toString(), {
      method: request.method,
      headers,
      signal: AbortSignal.timeout(25000)
    });
    if (!upstream.ok && upstream.status !== 206) {
      return json({ error: "Sentinel-2 COG returned " + upstream.status }, upstream.status);
    }
    const responseHeaders = new Headers({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "Accept-Ranges, Content-Range, Content-Length, ETag, Last-Modified",
      "Cache-Control": "public, max-age=2592000",
      "X-Content-Type-Options": "nosniff"
    });
    for (const name of ["Accept-Ranges", "Content-Range", "Content-Length", "ETag", "Last-Modified", "Content-Type"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    return new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders
    });
  } catch (error) {
    console.warn("Sentinel-2 COG unavailable:", error?.message || error);
    return json({ error: "Sentinel-2 imagery is temporarily unavailable." }, 502);
  }
}


const GITHUB_MODULE_COMMIT="ef58629001e6cf1b40ad5c374659ef2aa6ac0c08";
const GITHUB_MODULE_PATHS=new Set([
  "/src/main.js",
  "/src/world/world-streamer-cc0.js",
  "/src/world/mesh-builders-cc0.js",
  "/src/world/surface-materials-natural.js",
  "/src/world/road-reference-textures.js"
]);

async function serveUpdatedIndex(request,env){
  const url=new URL(request.url);
  if(request.method!=="GET"||(url.pathname!=="/"&&url.pathname!=="/index.html"))return null;
  const asset=await env.ASSETS.fetch(request);
  if(!asset.ok)return asset;
  let html=await asset.text();
  html=html.replace(/main\.js\?v=[^"'\s]+/,"main.js?v="+GITHUB_MODULE_COMMIT.slice(0,12));
  const headers=new Headers(asset.headers);
  headers.set("Content-Type","text/html; charset=utf-8");
  headers.set("Cache-Control","no-store");
  headers.set("X-Content-Type-Options","nosniff");
  return new Response(html,{status:asset.status,statusText:asset.statusText,headers});
}

async function serveGitHubModule(request){
  const url=new URL(request.url);
  if(request.method!=="GET"||!GITHUB_MODULE_PATHS.has(url.pathname))return null;
  const upstreamUrl="https://raw.githubusercontent.com/tp5000/earthstream-world/"+GITHUB_MODULE_COMMIT+"/public"+url.pathname;
  try{
    const upstream=await fetch(upstreamUrl,{cf:{cacheEverything:true,cacheTtl:86400}});
    if(!upstream.ok)return json({error:"Updated game module unavailable.",path:url.pathname,status:upstream.status},502);
    const headers=new Headers(upstream.headers);
    headers.set("Content-Type","text/javascript; charset=utf-8");
    headers.set("Cache-Control","no-store");
    headers.set("X-Content-Type-Options","nosniff");
    headers.set("X-EarthStream-Module-Commit",GITHUB_MODULE_COMMIT);
    return new Response(upstream.body,{status:200,headers});
  }catch(error){
    console.warn("GitHub module source unavailable:",url.pathname,error?.message||error);
    return json({error:"Updated game module could not be retrieved.",path:url.pathname},502);
  }
}

const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
export default {
  async fetch(request, env) {
    const url=new URL(request.url);
    if(url.pathname==="/__debug") {
      return json({ok:true,service:"EarthStream World",hosting:"Cloudflare Workers Static Assets",source:"GitHub main",hatchableProxy:false,staticAssets:true});
    }
    if(url.pathname==="/api/sentinel-search") {
      return sentinelSearch(request);
    }
    if(url.pathname==="/api/sentinel-cog") {
      return sentinelCog(request);
    }
    if(url.pathname==="/api/copernicus-dem") {
      return copernicusDemTile(request);
    }
    if(url.pathname==="/api/microsoft-index") {
      if(request.method!=="GET") return json({error:"Method not allowed."},405);
      return microsoftBuildingsIndex(request);
    }
    if(url.pathname==="/api/microsoft-tile") {
      if(request.method!=="GET") return json({error:"Method not allowed."},405);
      return microsoftBuildingsTile(request);
    }
    if(url.pathname==="/api/osm-region") {
      if(request.method!=="GET") return json({error:"Method not allowed."},405);
      let status=200;
      const res={status(code){status=code;return this;},json(data){return json(data,status);}};
      return osmRegion({query:Object.fromEntries(url.searchParams.entries())},res);
    }
    const updatedIndex=await serveUpdatedIndex(request,env);
    if(updatedIndex)return updatedIndex;
    const githubModule=await serveGitHubModule(request);
    if(githubModule)return githubModule;
    if(!env.ASSETS) return new Response("Static asset binding is missing.",{status:500});
    const assetResponse=await env.ASSETS.fetch(request);
    if(!assetResponse.ok) return assetResponse;
    const pathname=url.pathname;
    const mime=pathname==="/"||pathname.endsWith(".html")?"text/html; charset=utf-8":
      pathname.endsWith(".css")?"text/css; charset=utf-8":
      pathname.endsWith(".js")?"text/javascript; charset=utf-8":
      pathname.endsWith(".json")?"application/json; charset=utf-8":null;
    if(!mime) return assetResponse;
    const headers=new Headers(assetResponse.headers);
    headers.set("Content-Type",mime);
    headers.set("X-Content-Type-Options","nosniff");
    return new Response(assetResponse.body,{status:assetResponse.status,statusText:assetResponse.statusText,headers});
  }
};
