import { localBounds, localToGeo } from "../core/geo.js?v=2";

let geotiffTask = null;
const sceneCache = new Map();
async function getGeoTiff() {
  if (!geotiffTask) {
    geotiffTask = import("https://cdn.jsdelivr.net/npm/geotiff@2.1.3/+esm")
      .then(module => {
        const preferred = module.default || module;
        if (typeof preferred.fromUrl !== "function") throw new Error("GeoTIFF reader unavailable.");
        return preferred;
      })
      .catch(error => { geotiffTask = null; throw error; });
  }
  return geotiffTask;
}
function toUtm(lon, lat, epsg) {
  const code = Number(epsg);
  const zone = code >= 32601 && code <= 32660 ? code - 32600 :
    code >= 32701 && code <= 32760 ? code - 32700 : 0;
  if (!zone) throw new Error("Unsupported Sentinel-2 scene projection.");
  const a = 6378137, eccentricitySquared = 0.00669437999014, k0 = 0.9996;
  const eccentricityPrimeSquared = eccentricitySquared / (1 - eccentricitySquared);
  const latitude = lat * Math.PI / 180;
  const longitude = lon * Math.PI / 180;
  const longitudeOrigin = ((zone - 1) * 6 - 180 + 3) * Math.PI / 180;
  const sinLat = Math.sin(latitude), cosLat = Math.cos(latitude), tanLat = Math.tan(latitude);
  const n = a / Math.sqrt(1 - eccentricitySquared * sinLat * sinLat);
  const t = tanLat * tanLat, c = eccentricityPrimeSquared * cosLat * cosLat;
  const aa = cosLat * (longitude - longitudeOrigin);
  const e2 = eccentricitySquared, e4 = e2 * e2, e6 = e4 * e2;
  const m = a * ((1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * latitude
    - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * latitude)
    + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * latitude)
    - (35 * e6 / 3072) * Math.sin(6 * latitude));
  const easting = 500000 + k0 * n * (aa + (1 - t + c) * aa ** 3 / 6
    + (5 - 18 * t + t * t + 72 * c - 58 * eccentricityPrimeSquared) * aa ** 5 / 120);
  let northing = k0 * (m + n * tanLat * (aa * aa / 2
    + (5 - t + 9 * c + 4 * c * c) * aa ** 4 / 24
    + (61 - 58 * t + t * t + 600 * c - 330 * eccentricityPrimeSquared) * aa ** 6 / 720));
  if (code >= 32701 && code <= 32760) northing += 10000000;
  return { x: easting, y: northing };
}
function proxyUrl(assetUrl) {
  const url = new URL("/api/sentinel-cog", location.origin);
  url.searchParams.set("url", assetUrl);
  return url.toString();
}
async function searchScenes(bounds) {
  const rounded = [bounds.west, bounds.south, bounds.east, bounds.north].map(v => Number(v.toFixed(3)));
  const cacheKey = rounded.join(",");
  if (sceneCache.has(cacheKey)) return sceneCache.get(cacheKey);
  const task = (async () => {
    const endpoint = new URL("/api/sentinel-search", location.origin);
    endpoint.searchParams.set("bbox", rounded.join(","));
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(22000) });
    if (!response.ok) throw new Error("Sentinel-2 scene search returned " + response.status);
    const result = await response.json();
    return result.items || [];
  })();
  sceneCache.set(cacheKey, task);
  try {
    const items = await task;
    while (sceneCache.size > 36) sceneCache.delete(sceneCache.keys().next().value);
    return items;
  } catch (error) {
    sceneCache.delete(cacheKey);
    throw error;
  }
}
function imageWindow(points, imageBounds, width, height) {
  const [west, south, east, north] = imageBounds;
  if (!(east > west && north > south)) throw new Error("Sentinel-2 image has invalid projected bounds.");
  const pixels = points.map(point => ({
    x: (point.x - west) / (east - west) * width,
    y: (north - point.y) / (north - south) * height
  }));
  const minX = Math.min(...pixels.map(point => point.x));
  const maxX = Math.max(...pixels.map(point => point.x));
  const minY = Math.min(...pixels.map(point => point.y));
  const maxY = Math.max(...pixels.map(point => point.y));
  if (minX < -3 || minY < -3 || maxX > width + 3 || maxY > height + 3) {
    throw new Error("Selected Sentinel-2 scene does not fully cover the requested area.");
  }
  const left = Math.max(0, Math.floor(minX) - 2);
  const top = Math.max(0, Math.floor(minY) - 2);
  const right = Math.min(width, Math.ceil(maxX) + 3);
  const bottom = Math.min(height, Math.ceil(maxY) + 3);
  if (right <= left || bottom <= top) throw new Error("Sentinel-2 raster window is empty.");
  return [left, top, right, bottom];
}
export async function loadSentinelImage(origin, radius, size = 256) {
  try {
    const bounds = localBounds(origin, radius);
    if (bounds.east < bounds.west) return null;
    const items = await searchScenes(bounds);
    const candidates = items.filter(item =>
      item.asset?.href && Number.isFinite(Number(item.epsg)) &&
      Number(item.cloudCover) <= 45
    );
    if (!candidates.length) return null;
    const { fromUrl } = await getGeoTiff();
    let lastError = null;
    for (const item of candidates) {
      try {
        const tiff = await fromUrl(proxyUrl(item.asset.href));
        const image = await tiff.getImage();
        const imageBounds = image.getBoundingBox();
        if (!Array.isArray(imageBounds) || imageBounds.length !== 4 ||
            imageBounds.some(value => !Number.isFinite(value))) {
          throw new Error("Sentinel-2 scene georeferencing is invalid.");
        }
        const corners = [
          localToGeo(-radius, -radius, origin), localToGeo(radius, -radius, origin),
          localToGeo(-radius, radius, origin), localToGeo(radius, radius, origin)
        ].map(point => toUtm(point.lon, point.lat, item.epsg));
        const window = imageWindow(corners, imageBounds, image.getWidth(), image.getHeight());
        const raster = await image.readRasters({
          window,
          width: size,
          height: size,
          interleave: true,
          resampleMethod: "bilinear"
        });
        const samples = image.getSamplesPerPixel?.() || Math.floor(raster.length / (size * size));
        if (samples < 3 || raster.length < size * size * samples) {
          throw new Error("Sentinel-2 true-colour asset has fewer than three bands.");
        }
        const data = new Uint8Array(size * size * 4);
        for (let i = 0, source = 0; i < size * size; i++, source += samples) {
          const red = Number(raster[source]), green = Number(raster[source + 1]), blue = Number(raster[source + 2]);
          if (![red, green, blue].every(Number.isFinite)) continue;
          const target = i * 4;
          data[target] = Math.max(0, Math.min(255, red));
          data[target + 1] = Math.max(0, Math.min(255, green));
          data[target + 2] = Math.max(0, Math.min(255, blue));
          data[target + 3] = red === 0 && green === 0 && blue === 0 ? 0 : 255;
        }
        return {
          data,
          size,
          source: "Copernicus Sentinel-2 L2A",
          datetime: item.datetime || null,
          cloudCover: Number(item.cloudCover)
        };
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError) console.info("No usable Sentinel-2 scene for this world sector:", lastError.message || lastError);
    return null;
  } catch (error) {
    console.info("Sentinel-2 imagery unavailable; retaining terrain materials:", error?.message || error);
    return null;
  }
}
