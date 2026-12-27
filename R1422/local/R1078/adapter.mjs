import {verifiedLink} from '../R1077/store.mjs'
// Proposed table only. No DDL or installation at runtime. Caller owns transaction.
export const insertSql=`INSERT dbo.tongxin_receipt_link101_v1(hotel_id,operation_id,expectation_ref,evidence_ref,evidence_digest,run_id,revision)
 SELECT e.hotel_id,e.operation_id,e.expectation_ref,v.evidence_ref,v.evidence_digest,@runId,@revision
 FROM dbo.tongxin_expected101_v1 e WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.tongxin_card_event_v5 v WITH(UPDLOCK,HOLDLOCK)
 ON v.hotel_id=e.hotel_id AND v.operation_id=e.operation_id AND v.actor_id=e.actor_id
 WHERE e.hotel_id=@hotelId AND e.operation_id=@operationId AND e.expectation_ref=@attemptId
 AND v.event_kind='succeeded' AND v.evidence_ref=@evidenceRef AND v.evidence_digest=CONVERT(binary(32),@digest,2)
 AND NOT EXISTS(SELECT 1 FROM dbo.tongxin_receipt_link101_v1 WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND operation_id=@operationId)`
export const readSql=`SELECT hotel_id hotelId,operation_id operationId,expectation_ref attemptId,evidence_ref evidenceRef,LOWER(CONVERT(varchar(64),evidence_digest,2)) digest,run_id runId,revision FROM dbo.tongxin_receipt_link101_v1 WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND operation_id=@operationId`
const guid=x=>typeof x==='string'&&/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(x)
function normalize(r){
 if(![r.operationId,r.attemptId,r.evidenceRef].every(guid)||typeof r.runId!=='string'||!r.runId.trim()||r.runId.length>256||typeof r.digest!=='string'||!/^[a-f0-9]{64}$/.test(r.digest))throw Error('invalid-link')
 const n=(x,min)=>{if(!['string','number','bigint'].includes(typeof x)||!Number.isSafeInteger(Number(x))||String(Number(x))!==String(x)||Number(x)<min)throw Error('invalid-number');return Number(x)}
 return Object.freeze({hotelId:n(r.hotelId,1),operationId:r.operationId.toLowerCase(),attemptId:r.attemptId.toLowerCase(),evidenceRef:r.evidenceRef.toLowerCase(),runId:r.runId,revision:n(r.revision,0),digest:r.digest})
}
const link=verifiedLink({insertOnce:(db,row)=>db.query(insertSql,row),readByOperation:async(db,k)=>(await db.query(readSql,k)).map(normalize)})
export function linkReceiptInTransaction(db,row){return link(db,normalize(row))}
