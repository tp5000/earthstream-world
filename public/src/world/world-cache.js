const DB_NAME="earthstream-world-cache-v1",DB_VERSION=2,STORE="regions",META="region-lru",MAX_CACHED_REGIONS=64;
let databasePromise=null;
function openDatabase(){
  if(databasePromise)return databasePromise;
  databasePromise=new Promise((resolve,reject)=>{
    if(!("indexedDB" in window)){resolve(null);return;}
    const request=indexedDB.open(DB_NAME,DB_VERSION);
    request.onupgradeneeded=()=>{
      const db=request.result;
      if(!db.objectStoreNames.contains(STORE))db.createObjectStore(STORE,{keyPath:"key"});
      if(!db.objectStoreNames.contains(META))db.createObjectStore(META,{keyPath:"key"});
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  }).catch(error=>{databasePromise=null;throw error;});
  return databasePromise;
}
export async function readRegionCache(key,maxAgeMs=86400000){
  try{
    const db=await openDatabase();if(!db)return null;
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction([STORE,META],"readwrite"),store=tx.objectStore(STORE),lru=tx.objectStore(META);
      const request=store.get(key);
      request.onsuccess=()=>{
        const row=request.result;
        if(row&&Date.now()-row.savedAt<maxAgeMs){
          lru.put({key,lastUsed:Date.now()});resolve(row.value);
        }else{
          if(row)store.delete(key);
          lru.delete(key);resolve(null);
        }
      };
      tx.onerror=()=>reject(tx.error||request.error);
      tx.onabort=()=>reject(tx.error||new Error("World cache read aborted."));
    });
  }catch{return null;}
}
export async function writeRegionCache(key,value){
  try{
    const db=await openDatabase();if(!db)return;
    await new Promise((resolve,reject)=>{
      const tx=db.transaction([STORE,META],"readwrite"),store=tx.objectStore(STORE),lru=tx.objectStore(META),now=Date.now();
      store.put({key,value,savedAt:now});lru.put({key,lastUsed:now});
      const indexRequest=lru.getAll();
      indexRequest.onsuccess=()=>{
        const rows=indexRequest.result.sort((a,b)=>b.lastUsed-a.lastUsed);
        for(const stale of rows.slice(MAX_CACHED_REGIONS)){store.delete(stale.key);lru.delete(stale.key);}
      };
      tx.oncomplete=resolve;
      tx.onerror=()=>reject(tx.error);
      tx.onabort=()=>reject(tx.error||new Error("World cache write aborted."));
    });
  }catch(error){console.warn("World cache write skipped:",error);}
}
