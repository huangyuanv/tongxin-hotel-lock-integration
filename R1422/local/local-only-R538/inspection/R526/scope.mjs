import {AsyncLocalStorage} from 'node:async_hooks'
import {inspectionEntry} from '../R524/entry.mjs'
export function inspectionScope(hotelId,host){
 const scope=new AsyncLocalStorage()
 const entry=inspectionEntry(hotelId,{
  prepare(owner){
   const signal=scope.getStore()
   if(!signal)throw Error('missing-request')
   signal.throwIfAborted()
   return host.prepare(owner,signal)
  },
  dispatch:(...args)=>host.dispatch(...args)
 })
 function wrap(handler){
  return async function(req,res,...args){
   if(req.method!=='POST'||!entry.pattern.test(req.url))return handler.call(this,req,res,...args)
   const ctrl=new AbortController()
   const stop=()=>ctrl.abort()
   req.once('aborted',stop)
   res.once('close',stop)
   if(req.aborted||res.destroyed)stop()
   try{return await scope.run(ctrl.signal,()=>handler.call(this,req,res,...args))}
   finally{stop();req.off('aborted',stop);res.off('close',stop)}
  }
 }
 return {entry,wrap}
}
