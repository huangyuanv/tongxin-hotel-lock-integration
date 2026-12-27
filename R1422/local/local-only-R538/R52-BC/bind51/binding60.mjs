import {core58} from './core58.mjs'
export function binding60({contexts,exclusiveLogin,snapshot,readBinding,now=Date.now,timeoutMs=8000}){
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>8000)throw Error('invalid-timeout')
 const active=new Set();return Object.freeze({async query({hotelId,actorId,sessionId}){
  if(![hotelId,actorId,sessionId].every(n=>Number.isSafeInteger(n)&&n>0))throw Error('invalid-session')
  const key=JSON.stringify([hotelId,actorId,sessionId])
  const c=contexts.get(key)
  if(!c)throw Error('context-required')
  if(active.has(key))throw Error('binding-busy');const check=()=>{if(contexts.get(key)!==c||c.identity?.hotelId!==hotelId||c.identity.actorId!==actorId||c.identity.sessionId!==sessionId)throw Error('context-changed')}
  const controller=new AbortController()
  let timer,pending
  check();active.add(key);const work=exclusiveLogin(c,async()=>{
   try{
    const result=await core58({now,snapshot:async s=>{
     check();controller.signal.throwIfAborted()
     const x=await snapshot(c,s,controller.signal)
     check();controller.signal.throwIfAborted()
     return Object.freeze({...x})
    },readBinding:(s,x,r,signal)=>{
     const combined=AbortSignal.any([signal,controller.signal])
     combined.throwIfAborted();check()
     pending=Promise.resolve(readBinding(c,s,x,r,combined))
     return pending
    }}).query({hotelId,actorId,sessionId})
    check()
    return result
   }finally{try{await pending}catch{}}
  })
  work.then(()=>active.delete(key),()=>active.delete(key))
  try{return await Promise.race([work,new Promise((_,reject)=>{
   timer=setTimeout(()=>{reject(Error('binding-timeout'));controller.abort()},timeoutMs)
  })])}finally{clearTimeout(timer)}
 }})
}

