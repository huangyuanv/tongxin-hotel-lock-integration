export function makeLoginGuard(){
 const keys=new Set(),objects=new WeakSet()
 return async function exclusive(c,perform){
  const ids=[c?.identity?.hotelId,c?.identity?.actorId,c?.identity?.sessionId]
  if(!ids.every(n=>Number.isSafeInteger(n)&&n>0))throw Error('login-context-invalid')
  const key=JSON.stringify(ids)
  if(keys.has(key)||objects.has(c))throw Object.assign(Error('login-in-progress'),{automaticRetry:false})
  keys.add(key);objects.add(c)
  try{return await perform()}finally{objects.delete(c);keys.delete(key)}
 }
}
