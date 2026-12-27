function scopeGap(s){
 if(!s||s.kind!=='guest')return 'card-kind-unverified'
 if(s.count===null)return 'list-missing'
 if(s.count===0)return 'empty-not-proven-blank'
 if(s.observation==='different-room-observed')return 'other-room-observed'
 if(s.observation==='target-in-observed-entries-only')return 'coverage-unverified'
 return 'unresolved-room'
}
import {holdPreparedUntilScopeContractConfirmed} from './写前授权范围待证_隔离草案_20261218/写前范围待证门禁_未接线.mjs';
// Isolated composition seam: no credentials, transport, database or routes.
// Callers must supply authenticated, room-scoped session and durable writer.
export function createDeferredCardHost({openSession, createWriter, now=Date.now}) {
 if(typeof openSession!=='function'||typeof createWriter!=='function'||typeof now!=='function') throw Error('ports-required');
 return Object.freeze({async prepare(input) {
  if(!input||!Number.isSafeInteger(input.roomId)||input.roomId<1||input.roomIds!==undefined&&(!Array.isArray(input.roomIds)||input.roomIds.length!==1||input.roomIds[0]!==input.roomId))throw Error('single-room-scope-required');
  const scope=Object.freeze({...input,roomIds:Object.freeze([input.roomId]),...(input.stay?{stay:Object.freeze({...input.stay})}:{})});
  const session=await openSession(scope);
  if(!session||typeof session.readGuestCard!=='function'||typeof session.resolvePrepared!=='function'||!Number.isSafeInteger(session.validUntil)||session.validUntil<=now()) throw Error('session-unavailable');

  let state='unread', consumed=false,readUntil=0;
  return Object.freeze({hotelId:scope.hotelId,roomId:scope.roomId,roomIds:scope.roomIds,newEncryptedCard:false,cardEvidenceState:'read-required',validUntil:session.validUntil,
   async readGuestCard(confirmation,recheck){
    if(state!=='unread'||confirmation!=='READ_CURRENT_GUEST_CARD'||typeof recheck!=='function'||now()>=session.validUntil)throw Error('read-unavailable');
    state='reading';
    try {await recheck();const result=await session.readGuestCard(scope,confirmation,recheck);await recheck();if(now()>=session.validUntil)throw Error('expired');if(!result||!Object.isFrozen(result)||Reflect.ownKeys(result).length!==4||
 !['state','validUntil','cardNumberOmitted','automaticRetry'].every(k=>Object.hasOwn(Object.getOwnPropertyDescriptor(result,k)??{},'value'))||
 result.state!=='guest-card-read-current'||result.cardNumberOmitted!==true||result.automaticRetry!==false||
 !Number.isSafeInteger(result.validUntil)||result.validUntil<=now())throw Error('invalid-read-receipt');
 readUntil=Math.min(result.validUntil,session.validUntil);state='read';return Object.freeze({...result,validUntil:readUntil});}catch(e){state='failed';throw e;}
   },
   async execute(confirmation,recheck){
    if(consumed||state!=='read'||confirmation!=='WRITE_CARD'||typeof recheck!=='function')throw Error('write-unavailable');
    consumed=true;state='executing';
    const expiredReceipt=()=>Object.freeze({state:'issue-card-evidence-expired-not-sent',requestNotSent:true,cardMayBeModified:false,businessAccepted:false,automaticRetry:false,physicalCardWrittenVerified:false,physicalDoorOpenedVerified:false});
    const expired=()=>{const t=now();if(!Number.isSafeInteger(t))throw Error("clock-invalid");return t>=readUntil||t>=session.validUntil};
    if(expired())return expiredReceipt();
    await recheck();
    if(expired())return expiredReceipt();const prepared=await session.resolvePrepared(scope);
    await recheck();if(expired())return expiredReceipt();
    if(prepared?.hotelId!==scope.hotelId||prepared?.roomId!==scope.roomId||prepared?.actorId!==scope.actorId||prepared?.sessionId!==scope.sessionId||prepared?.operationId!==scope.operationId||JSON.stringify(prepared?.roomIds)!==JSON.stringify(scope.roomIds)||prepared?.newEncryptedCard!==true||!Number.isSafeInteger(prepared?.validUntil)||prepared.validUntil>session.validUntil||prepared.validUntil<=now())throw Error('prepared-scope-invalid');
    // All current scope evidence is incomplete. Gate before writer/claim transaction.
    let held;
    try{held=holdPreparedUntilScopeContractConfirmed(prepared)}
    catch{return Object.freeze({state:'issue-plan-unavailable-not-sent',requestNotSent:true,cardMayBeModified:false,businessAccepted:false,automaticRetry:false,physicalCardWrittenVerified:false,physicalDoorOpenedVerified:false})}
    try{held.dependencies.assertDispatch();throw Error('unexpected-gate-return')}
    catch(error){if(error?.message!=='prewrite-scope-contract-unverified-no-send')throw Error('prepared-scope-invalid');return Object.freeze({state:'issue-prewrite-scope-unverified-not-sent',reason:'prewrite-scope-contract-unverified',scopeGap:scopeGap(prepared.scopeSummary),scopeObservation:prepared.scopeSummary?.kind!=='guest'?'card-kind-unverified':prepared.scopeSummary?.scope==='existing-authorization-entries-observed'&&prepared.scopeSummary?.observation==='target-in-observed-entries-only'?'target-in-observed-entries-only':prepared.scopeSummary?.scope==='existing-authorization-entries-observed'&&prepared.scopeSummary?.observation==='different-room-observed'?'different-room-observed':['authorization-list-missing','explicit-empty-list-observed-completeness-unverified','existing-authorization-entries-observed'].find(x=>x===prepared.scopeSummary?.scope)??'unknown',requestNotSent:true,cardMayBeModified:false,businessAccepted:false,automaticRetry:false,physicalCardWrittenVerified:false,physicalDoorOpenedVerified:false});}
    if(expired()||now()>=prepared.validUntil)return expiredReceipt();const writer=await createWriter(scope,prepared);
    if(typeof writer?.execute!=='function')throw Error('writer-unavailable');
    await recheck();
    return writer.execute(confirmation,recheck);
   }
  });
 }});
}
