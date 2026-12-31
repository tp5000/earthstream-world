import { onRequestGet } from "./functions/api/osm-region.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/osm-region") {
      if (request.method !== "GET") return new Response("Method not allowed", {status:405});
      return onRequestGet({request, waitUntil: promise => ctx.waitUntil(promise)});
    }
    return env.ASSETS.fetch(request);
  }
};
