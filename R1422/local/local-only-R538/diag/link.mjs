import {AsyncLocalStorage} from 'node:async_hooks'
import {observation} from './telemetry.mjs'
const scope=new AsyncLocalStorage()
export function withQueryId(id,run){
 return scope.run(typeof id==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)?id:null,run)
}
export function observed(sink){
 let pending=0,dropped=0
 const emit=observation(line=>{
  if(pending>=32){dropped++;return}
  pending++
  const out=JSON.stringify({...JSON.parse(line),requestId:scope.getStore()??null})
  void Promise.resolve().then(()=>sink(out)).catch(()=>{dropped++}).finally(()=>{pending--})
 })
 emit.stats=()=>({pending,dropped})
 return emit
}
