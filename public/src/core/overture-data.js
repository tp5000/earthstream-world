// Best-effort Overture building supplement.
// Overture's published PMTiles are an inspection-oriented derivative, so they are
// deliberately supplemental: OSM remains authoritative for roads and connectivity.
const RELEASE = "2026-12-16.0";
const ARCHIVE_URL = "https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/" + RELEASE + "/buildings.pmtiles";
const MAX_BUILDINGS = (() => {
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const memory = typeof navigator !== "undefined" ? Number(navigator.deviceMemory) || 0 : 0;
  return coarse || (memory > 0 && memory <= 8) ? 180 : 420;
})();
let archiveTask = null;
let decoderTask = null;
const tileCache = new Map();

async function getArchive() {
  if (!archiveTask) {
    archiveTask = import("https://cdn.jsdelivr.net/npm/pmtiles@4.3.0/+esm")
      .then(({ PMTiles }) => {
        if (typeof PMTiles !== "function") throw new Error("PMTiles reader unavailable.");
        const archive = new PMTiles(ARCHIVE_URL);
        return archive.getHeader().then(header => ({ archive, header }));
      })
      .catch(error => { archiveTask = null; throw error; });
  }
  return archiveTask;
}
async function getDecoder() {
  if (!decoderTask) {
    decoderTask = Promise.all([
      import("https://cdn.jsdelivr.net/npm/@mapbox/vector-tile@2.0.4/+esm"),
      import("https://cdn.jsdelivr.net/npm/pbf@4.0.1/+esm")
    ]).then(([vectorModule, pbfModule]) => {
      const VectorTile = vectorModule.VectorTile || vectorModule.default?.VectorTile;
      const Pbf = pbfModule.default || pbfModule.Pbf;
      if (typeof VectorTile !== "function" || typeof Pbf !== "function") {
        throw new Error("Overture vector tile decoder unavailable.");
      }
      return { VectorTile, Pbf };
    }).catch(error => { decoderTask = null; throw error; });
  }
  return decoderTask;
}
function xyz(lon, lat, zoom) {
  const n = 2 ** zoom;
  const safeLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const radians = safeLat * Math.PI / 180;
  return {
    x: Math.max(0, Math.min(n - 1, Math.floor((lon + 180) / 360 * n))),
    y: Math.max(0, Math.min(n - 1, Math.floor((1 - Math.asinh(Math.tan(radians)) / Math.PI) * .5 * n)))
  };
}
function boundsFor(points) {
  if (!Array.isArray(points) || points.length < 4) return null;
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity, lon = 0, lat = 0;
  for (const point of points) {
    const x = Number(point.lon), y = Number(point.lat);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    west = Math.min(west, x); east = Math.max(east, x);
    south = Math.min(south, y); north = Math.max(north, y);
    lon += x; lat += y;
  }
  const centreLon = lon / points.length, centreLat = lat / points.length;
  const area = Math.max(0, (east - west) * Math.cos(centreLat * Math.PI / 180) * (north - south));
  return { west, south, east, north, centreLon, centreLat, area };
}
function duplicates(a, b) {
  const overlapW = Math.max(0, Math.min(a.east, b.east) - Math.max(a.west, b.west));
  const overlapH = Math.max(0, Math.min(a.north, b.north) - Math.max(a.south, b.south));
  const area = overlapW * overlapH;
  const minArea = Math.max(1e-12, Math.min(
    (a.east - a.west) * (a.north - a.south),
    (b.east - b.west) * (b.north - b.south)
  ));
  if (area / minArea < .78) return false;
  const cosLat = Math.cos((a.centreLat + b.centreLat) * .5 * Math.PI / 180);
  const dx = (a.centreLon - b.centreLon) * 111320 * cosLat;
  const dy = (a.centreLat - b.centreLat) * 111320;
  const tolerance = Math.max(2.5, Math.min(7, Math.sqrt(Math.max(1, minArea * 111320 ** 2)) * .12));
  return Math.hypot(dx, dy) <= tolerance;
}
function largestOuterRing(geometry) {
  if (!geometry || !Array.isArray(geometry.coordinates)) return null;
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] :
    geometry.type === "MultiPolygon" ? geometry.coordinates : [];
  const rings = polygons.map(polygon => polygon?.[0]).filter(ring => Array.isArray(ring) && ring.length >= 4);
  if (!rings.length) return null;
  const area = ring => {
    let value = 0;
    for (let i = 0; i < ring.length - 1; i++) value += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    return Math.abs(value * .5);
  };
  rings.sort((a, b) => area(b) - area(a));
  const points = rings[0].map(pair => ({ lon: Number(pair[0]), lat: Number(pair[1]) }));
  if (points.some(p => !Number.isFinite(p.lon) || !Number.isFinite(p.lat))) return null;
  if (Math.hypot(points[0].lon - points.at(-1).lon, points[0].lat - points.at(-1).lat) > 1e-8) {
    points.push({ ...points[0] });
  }
  return points;
}
async function getTile(archive, z, x, y) {
  const key = z + "/" + x + "/" + y;
  if (tileCache.has(key)) return tileCache.get(key);
  const task = archive.getZxy(z, x, y).catch(error => {
    tileCache.delete(key);
    throw error;
  });
  tileCache.set(key, task);
  try {
    const result = await task;
    while (tileCache.size > 120) tileCache.delete(tileCache.keys().next().value);
    return result;
  } catch (error) {
    tileCache.delete(key);
    throw error;
  }
}
export async function loadOvertureBuildings(bounds, existingElements = [], onProgress = () => {}) {
  try {
    if (!bounds || !Number.isFinite(bounds.west) || !Number.isFinite(bounds.east) ||
        bounds.east <= bounds.west || bounds.north <= bounds.south) return [];
    onProgress("Checking Overture supplemental building data…");
    const [{ archive, header }, { VectorTile, Pbf }] = await Promise.all([getArchive(), getDecoder()]);
    let zoom = Math.min(15, Number(header.maxZoom) || 15);
    const tileRange = level => {
      const nw = xyz(bounds.west, bounds.north, level);
      const se = xyz(bounds.east, bounds.south, level);
      return { x0: Math.min(nw.x, se.x), x1: Math.max(nw.x, se.x), y0: Math.min(nw.y, se.y), y1: Math.max(nw.y, se.y) };
    };
    let range = tileRange(zoom);
    while ((range.x1 - range.x0 + 1) * (range.y1 - range.y0 + 1) > 16 && zoom > (Number(header.minZoom) || 0)) {
      range = tileRange(--zoom);
    }
    const jobs = [];
    for (let x = range.x0; x <= range.x1; x++) {
      for (let y = range.y0; y <= range.y1; y++) jobs.push({ x, y });
    }
    const existingBounds = [];
    for (const element of existingElements) {
      if (element.type === "way" && element.tags?.building) {
        const bounds = boundsFor(element.geometry || []);
        if (bounds) existingBounds.push(bounds);
      }
    }
    const accepted = [], acceptedBounds = [], seenIds = new Set();
    let cursor = 0;
    const readBatch = async () => {
      while (cursor < jobs.length && accepted.length < MAX_BUILDINGS) {
        const job = jobs[cursor++];
        try {
          const tile = await getTile(archive, zoom, job.x, job.y);
          if (!tile?.data?.byteLength) continue;
          const vector = new VectorTile(new Pbf(tile.data));
          for (const [layerName, layer] of Object.entries(vector.layers || {})) {
            if (!/building/i.test(layerName)) continue;
            for (let index = 0; index < layer.length && accepted.length < MAX_BUILDINGS; index++) {
              const feature = layer.feature(index);
              if (feature.type !== 3) continue;
              const id = String(feature.id ?? feature.properties?.id ?? "");
              if (id && seenIds.has(id)) continue;
              let geojson;
              try { geojson = feature.toGeoJSON(job.x, job.y, zoom); } catch { continue; }
              const points = largestOuterRing(geojson?.geometry);
              const footprint = boundsFor(points);
              if (!points || !footprint) continue;
              if (footprint.east < bounds.west || footprint.west > bounds.east ||
                  footprint.north < bounds.south || footprint.south > bounds.north) continue;
              if (existingBounds.some(existing => duplicates(footprint, existing)) ||
                  acceptedBounds.some(existing => duplicates(footprint, existing))) continue;
              const props = feature.properties || {};
              const tags = {
                building: String(props.subtype || props.class || "yes"),
                source: "Overture Maps",
                "overture:id": id || "unknown"
              };
              const height = Number(props.height);
              const floors = Number(props.num_floors ?? props.levels);
              const roofHeight = Number(props.roof_height);
              if (Number.isFinite(height) && height > 0 && height < 500) tags.height = String(height);
              if (Number.isFinite(floors) && floors > 0 && floors < 200) tags["building:levels"] = String(floors);
              if (Number.isFinite(roofHeight) && roofHeight > 0 && roofHeight < 100) tags["roof:height"] = String(roofHeight);
              for (const [sourceKey, tagKey] of [
                ["roof_shape", "roof:shape"], ["roof_material", "roof:material"], ["roof_color", "roof:colour"],
                ["facade_material", "building:material"], ["facade_color", "building:colour"]
              ]) if (props[sourceKey]) tags[tagKey] = String(props[sourceKey]);
              accepted.push({
                type: "way",
                id: "overture:" + (id || [footprint.centreLon.toFixed(6), footprint.centreLat.toFixed(6)].join(":")),
                tags,
                geometry: points,
                nodeIds: []
              });
              acceptedBounds.push(footprint);
              if (id) seenIds.add(id);
            }
          }
        } catch (error) {
          console.info("Overture tile skipped:", job.x, job.y, error?.message || error);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, readBatch));
    return accepted;
  } catch (error) {
    console.info("Overture supplement unavailable; keeping existing building data:", error?.message || error);
    return [];
  }
}
