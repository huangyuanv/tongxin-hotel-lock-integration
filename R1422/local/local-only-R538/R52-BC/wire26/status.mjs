import {statusAdapter} from '../adapter24/status.mjs';
export function transactionalStatus({runTransaction,makeReadDevice,guard,contexts,lease,clock,hotelId,roomId,localIssuerId}){
 return async raw=>{
  const i=Object.freeze({hotelId,roomId,localIssuerId,actorId:raw.actorId,sessionId:raw.sessionId});
  const matches=x=>x?.hotelId===hotelId&&x.actorId===i.actorId&&x.sessionId===i.sessionId;
  const valid=()=>matches(raw)&&raw.roomId===roomId&&raw.localIssuerId===localIssuerId;
  if(!valid())throw Error("wrong-scope");
  const key=JSON.stringify([i.hotelId,i.actorId,i.sessionId]),c=contexts.get(key);
  if(!c)throw Error('no-context');
  return guard(c,async()=>{
   const end=c.authenticationExpiresAt,epoch=c.authenticationLeaseEpoch;
   const assertCurrent=()=>{
    const now=clock(),live=lease(i);
    if(!valid()||!matches(c.identity)||contexts.get(key)!==c||!Number.isSafeInteger(now)||!Number.isSafeInteger(end)||now>=end||
     c.authenticationExpiresAt!==end||c.authenticated!==true||!Number.isSafeInteger(epoch)||
     c.authenticationLeaseEpoch!==epoch||live?.active!==true||live.epoch!==epoch)throw Error('status-ended');
   };
   assertCurrent();
   const result=await runTransaction(async db=>{
    assertCurrent();
    const query=(s,p)=>db.query(s,p);
    const readDevice=makeReadDevice(Object.freeze({query}));
    const same=(target,work)=>{if(target!==c)throw Error('context-changed');return work()};
    return statusAdapter({contexts,lease,clock,hotelId,roomId,localIssuerId,guard:same,readDevice,
     run:async(s,p)=>({recordset:await query(s,p)})})(i);
   },assertCurrent);
   assertCurrent();
   return result;
  });
 };
}

