export const eventSql='SELECT hotel_id,operation_id,event_kind,actor_id,evidence_ref,evidence_digest FROM dbo.tongxin_card_event_v5 WHERE hotel_id=@hotelId AND operation_id=@operationId AND event_kind IN (\'succeeded\',\'failed\',\'unknown\')'
// The result event and the private link must be read separately in the same snapshot.
export function mapEvidence(event,link,expected){
 const text=v=>typeof v==='string'&&v.trim().length>0
 const fail=reason=>({reason})
 if(!event||!text(event.evidence_ref)||!(event.evidence_digest instanceof Uint8Array)||event.evidence_digest.length!==32)return fail('missing-event-fields')
 if(!link||!text(link.evidenceRef)||typeof link.digest!=='string'||!/^[a-f0-9]{64}$/.test(link.digest))return fail('missing-link-fields')
 if(event.event_kind!=='succeeded')return fail('not-accepted')
 if(event.hotel_id!==expected.hotelId||event.operation_id!==expected.operationId||event.actor_id!==expected.actorId||
 ['hotelId','operationId','attemptId','runId','revision'].some(k=>expected[k]==null||link[k]!==expected[k]))return fail('scope-conflict')
 const e={hotelId:event.hotel_id,operationId:event.operation_id,evidenceRef:event.evidence_ref,digest:Buffer.from(event.evidence_digest).toString('hex'),status:'issue-business-accepted'}
 if(e.evidenceRef!==link.evidenceRef)return fail('reference-conflict')
 if(e.digest!==link.digest)return fail('digest-conflict')
 return {reason:'matched',snapshot:{events:[{...e,attemptId:link.attemptId,runId:link.runId,revision:link.revision}],links:[{...link}],expectations:[expected]}}
}
