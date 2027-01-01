export class WorldScheduler{
  constructor(concurrency=3){this.concurrency=concurrency;this.active=0;this.queue=[];this.jobs=new Map();this.sequence=0;}
  schedule(key,priority,run){
    const existing=this.jobs.get(key);if(existing)return existing.promise;
    let resolve,reject;
    const promise=new Promise((a,b)=>{resolve=a;reject=b;});
    const job={key,priority:Number(priority)||0,run,resolve,reject,promise,sequence:this.sequence++,controller:new AbortController()};
    this.jobs.set(key,job);this.queue.push(job);this.queue.sort((a,b)=>b.priority-a.priority||a.sequence-b.sequence);this.drain();return promise;
  }
  drain(){
    while(this.active<this.concurrency&&this.queue.length){
      const job=this.queue.shift();if(this.jobs.get(job.key)!==job)continue;
      this.active++;
      Promise.resolve().then(()=>job.run(job.controller.signal)).then(job.resolve,job.reject).finally(()=>{
        if(this.jobs.get(job.key)===job)this.jobs.delete(job.key);
        this.active--;this.drain();
      });
    }
  }
  cancel(key){
    const job=this.jobs.get(key);if(!job)return false;
    job.controller.abort();
    const index=this.queue.indexOf(job);
    if(index>=0){this.queue.splice(index,1);this.jobs.delete(key);job.reject(new DOMException("Cancelled","AbortError"));}
    return true;
  }
  get pending(){return this.queue.length+this.active;}
}
