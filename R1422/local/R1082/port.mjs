import {linkReceiptInTransaction} from '../R1078/adapter.mjs'
const table="OBJECT_ID(N'dbo.tongxin_receipt_link101_v1',N'U')"
export const columns=`SELECT name,TYPE_NAME(user_type_id) kind,max_length bytes,is_nullable nullable,collation_name collation FROM sys.columns WHERE object_id=${table}`
export const keys=`SELECT i.index_id idx,c.name,ic.key_ordinal pos FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id JOIN sys.columns c ON c.object_id=i.object_id AND c.column_id=ic.column_id WHERE i.object_id=${table} AND i.is_unique=1 AND i.is_disabled=0 AND i.has_filter=0 AND i.is_hypothetical=0 AND i.ignore_dup_key=0 AND ic.key_ordinal>0 ORDER BY i.index_id,ic.key_ordinal`
const spec={hotel_id:['bigint',8],operation_id:['uniqueidentifier',16],expectation_ref:['uniqueidentifier',16],evidence_ref:['uniqueidentifier',16],evidence_digest:['binary',32],run_id:['nvarchar',512],revision:['bigint',8]}
export async function checkStorage(db){
 let rows,indices
 try{rows=await db.query(columns);indices=await db.query(keys)}catch{throw Error('receipt-storage-unverified')}
 if(!rows?.length||!Array.isArray(indices))throw Error('receipt-storage-unverified')
 const grouped=new Map()
 for(const k of indices){if(!grouped.has(k.idx))grouped.set(k.idx,[]);grouped.get(k.idx).push(k.name)}
 const unique=[...grouped.values()].map(g=>g.join(','))
 if(rows.length!==7||Object.entries(spec).some(([name,[kind,bytes]])=>!rows.some(r=>r.name===name&&r.kind===kind&&r.bytes===bytes&&[false,0].includes(r.nullable)&&(name!=='run_id'||r.collation==='Latin1_General_100_BIN2')))||!['hotel_id,operation_id','expectation_ref','evidence_ref'].every(v=>unique.includes(v)))throw Error('receipt-storage-incompatible')
}
export const receiptPort=Object.assign(linkReceiptInTransaction.bind(null),{checkStorage})
Object.freeze(receiptPort)
