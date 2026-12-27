import {createHash} from 'node:crypto';
import {createDeferredCardHost} from './延迟准备读卡发卡桥_隔离草案_20261217.mjs';
import {wrapControlledSession} from './读卡会话桥接端口_隔离草案_20261217.mjs';
import {createOfflineCardExecutor} from './候选只读副本/tongxin-host-runtime/issue-executor.mjs';
import {runInTongxinStationQueue} from './候选只读副本/tongxin-issue-host.mjs';
// Server-private ports only. No default credentials, authority, mapping or durable facts.
// commitDispatch MUST atomically revalidate the trusted read, current lease, employee,
// stay, tenant, issuer/mapping revisions and immutable operation snapshot; commit once
// before returning. Unknown commit must throw or return committed:false; NEVER retry.
export function createManufacturerIssueHost({getAuthenticatedHost,commitDispatch,recordOutcome,bindResult,now=Date.now}){
 if([getAuthenticatedHost,commitDispatch,recordOutcome,bindResult,now].some(x=>typeof x!=='function'))throw Error('durable-private-ports-required');
 const queue=work=>runInTongxinStationQueue('tongxin-current-issuer',work);
 return createDeferredCardHost({now,openSession:async scope=>{
  const host=await getAuthenticatedHost(scope),trusted=await host.getTrustedResponseSession(scope);
  const s=wrapControlledSession(await host.getControlledSingleRoomCardSession(scope),trusted.expiresAt,now);
  return Object.freeze({validUntil:s.validUntil,readGuestCard:(...args)=>queue(()=>s.readGuestCard(...args)),resolvePrepared:i=>s.resolvePrepared(i)});
 },createWriter:async(scope,p)=>({execute:async(confirmation,recheck)=>queue(async()=>{
  if(confirmation!=='WRITE_CARD')throw Error('explicit-write-required');
  await recheck();
  const snapshotDigest=createHash('sha256').update(JSON.stringify(p.operationSnapshot)).digest('hex');
  const raw=await commitDispatch(scope,p.operationSnapshot,snapshotDigest);
  const keys=['committed','operationId','hotelId','roomId','actorId','sessionId','automaticRetry','validUntil','snapshotDigest'];
  const receipt=Object.freeze(Object.fromEntries(keys.map(k=>{const d=raw&&Object.getOwnPropertyDescriptor(raw,k);if(!d||!Object.hasOwn(d,'value'))throw Error('committed-dispatch-required');return [k,d.value]})));
  if(receipt.committed!==true||['operationId','hotelId','roomId','actorId','sessionId'].some(k=>receipt[k]!==scope[k])||receipt.snapshotDigest!==snapshotDigest||receipt.automaticRetry!==false||!Number.isSafeInteger(receipt.validUntil)||receipt.validUntil>p.validUntil||receipt.validUntil<=now())throw Error('committed-dispatch-required');
  await recheck();
  const live=()=>{p.dependencies.assertDispatch();if(now()>=receipt.validUntil)throw Error('dispatch-expired')};
  const privateResultAudit=bindResult(scope,p,raw,recordOutcome);if(typeof privateResultAudit!=='function')throw Error('missing-result-audit');let intent=false;
  const executor=createOfflineCardExecutor({...p.dependencies,privateResultAudit,preparePlan:async()=>{
   await recheck();const plan=await p.dependencies.preparePlan();await recheck();live();
   return Object.freeze({...plan,evidence:Object.freeze({...plan.evidence,validUntil:Math.min(plan.evidence.validUntil,p.validUntil,receipt.validUntil)})});
  },request:(options,callback)=>{live();const req=p.dependencies.request(options,callback),end=req.end.bind(req);req.end=(...args)=>{try{live()}catch(e){req.destroy();throw e}return end(...args)};return req},audit:async event=>{
   if(event.event==='issue-intent'){if(intent)return false;intent=true;live();return true}
   return false;
  }});
  try{live();return await executor.execute(confirmation)}finally{executor.close()}
 })})});
}
