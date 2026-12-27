import {mapEvidence,eventSql} from '../R1075/map.mjs'
import {reopenLinked} from '../R1074/reopen.mjs'
const fields=['hotelId','operationId','attemptId','evidenceRef','digest','runId','revision']
export function verifiedLink(store){
 return async(db,row)=>{
 if(!db?.transactionRef||!fields.every(k=>row[k]!=null))return false
 const key=Object.freeze({hotelId:row.hotelId,operationId:row.operationId})
 await store.insertOnce(db,row)
 const rows=await store.readByOperation(db,key)
 return Array.isArray(rows)&&rows.length===1&&fields.every(k=>rows[0][k]===row[k])
 }
}
export function reopenStored(authorize,transaction,store){
 return reopenLinked(authorize,key=>transaction(async db=>{
 const events=await db.query(eventSql,key),links=await store.readByOperation(db,key),prior=await store.expected(db,key)
 if(![events,links,prior].every(x=>Array.isArray(x)&&x.length===1))return {events,links,expectations:prior}
 const data=mapEvidence(events[0],links[0],prior[0])
 if(!data.snapshot)throw Error(data.reason)
 return data.snapshot
 }))
}
