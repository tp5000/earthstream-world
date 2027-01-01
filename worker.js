const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});

export default {
  async fetch(request, env) {
    const url=new URL(request.url);
    if(url.pathname==="/__debug") {
      return json({ok:true,service:"EarthStream World",hosting:"Cloudflare Workers Static Assets",source:"GitHub main",hatchableProxy:false,staticAssets:true});
    }
    if(url.pathname==="/api/osm-region") {
      return json({error:"Use the browser's OpenStreetMap Overpass fallback."},404);
    }
    if(!env.ASSETS) return new Response("Static asset binding is missing.",{status:500});
    return env.ASSETS.fetch(request);
  }
};
