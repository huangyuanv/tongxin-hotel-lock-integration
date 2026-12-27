const marks=new WeakMap(),expired=new WeakSet();
export function resetObservation(c){marks.delete(c)}
export function observationWindow(c,i,contexts,lease,clock){
 const epoch=c.authenticationLeaseEpoch,end=c.authenticationExpiresAt;
 const key=JSON.stringify([i.hotelId,i.actorId,i.sessionId]);
 const mark=marks.get(c)??{last:0,ended:false,invalid:false};
 marks.set(c,mark);
 function check(){
  const l=lease(i),now=clock();
  if(marks.get(c)!==mark||contexts.get(key)!==c||!Number.isSafeInteger(epoch)||l?.active!==true||l.epoch!==epoch||
   c.authenticated!==true||c.authenticationLeaseEpoch!==epoch||c.authenticationExpiresAt!==end||
   !Number.isSafeInteger(end)||!Number.isSafeInteger(now))throw Error('observation-unconfirmed');
  if(mark.ended||now>=end){
   mark.ended=true;const e=Error('observation-login-window-ended');expired.add(e);throw e;
  }
  if(mark.invalid||now<mark.last){mark.invalid=true;throw Error('observation-unconfirmed')}
  mark.last=now;
 }
 return async fn=>{check();const v=await fn();check();return v};
}
export async function observeReply(run){
 try{return {status:200,body:await run()}}
 catch(e){
  if(!expired.has(e))throw e;
  expired.delete(e);
  return {status:409,body:{error:'issuer_observation_login_expired',automaticRetry:false}};
 }
}
