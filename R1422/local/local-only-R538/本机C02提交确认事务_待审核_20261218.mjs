// Server-private C02 transaction runner. Unknown COMMIT is never rolled back/retried.
export function createC02TransactionRunner({sql,pool,clock=Date.now}={}){
 if(!sql?.Transaction||!sql?.Request||!sql.ISOLATION_LEVEL?.SERIALIZABLE||!pool)throw Error('explicit-isolated-sql-required');
 return async(work,assertCurrent,registrationSignal=undefined)=>{
  if(typeof work!=='function'||typeof assertCurrent!=='function')throw Error('transaction-ports-required');
  const tx=new sql.Transaction(pool);let begun=false,rolled=false,commitStarted=false,committed=false;
  tx.on('rollback',()=>{rolled=true});
  const assert=()=>{const r=assertCurrent();if(r!==undefined){if(r&&typeof r.then==='function')r.catch(()=>{});throw Error('synchronous-void-guard-required')}};
  try{
   registrationSignal?.throwIfAborted();await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);begun=true;
   const query=async(statement,params={})=>{registrationSignal?.throwIfAborted();const r=new sql.Request(tx);r.timeout=5000;for(const[k,v]of Object.entries(params)){if(v instanceof Date){if(!Number.isFinite(v.getTime()))throw Error('date-invalid');r.input(k,sql.DateTime2(7),v)}else if(typeof v==='number'){if(!Number.isSafeInteger(v))throw Error('number-invalid');r.input(k,sql.BigInt,v)}else r.input(k,v)}const out=await r.query(statement);registrationSignal?.throwIfAborted();return out.recordset??[]};
   const g=(await query("SET LOCK_TIMEOUT 1000; SET XACT_ABORT ON; SELECT DB_NAME() db,CONVERT(varchar(36),database_guid) guid,(SELECT COUNT(*) FROM sys.database_files WHERE UPPER(physical_name) NOT LIKE 'C:%') bad FROM sys.database_recovery_status WHERE database_id=DB_ID()"))[0];
   if(g?.db!=='FixtureLab'||g.guid?.toUpperCase()!=='11111111-1111-4111-8111-111111111111'||Number(g.bad)!==0)throw Error('wrong-isolated-db');
   const db=Object.freeze({transactionRef:Symbol('isolated-evidence-transaction'),query,run:async(s,p)=>{const r=await query(s+';SELECT 1 operation_finished;',p);if(r.length!==1||r[0].operation_finished!==1)throw Error('write-unconfirmed');return 1}});
   const result=await work(db);assert();registrationSignal?.throwIfAborted();if(rolled)throw Error('transaction-already-rolled');commitStarted=true;await tx.commit();if(rolled)throw Error('rollback-during-commit');committed=true;assert();return result;
  }catch(error){if(begun&&!rolled&&!commitStarted){try{await tx.rollback()}catch{throw Error('rollback-unknown-no-retry',{cause:error})}}throw Error(committed?'committed-context-ended-no-retry':commitStarted?'commit-unknown-no-retry':'transaction-rejected',{cause:error})}
 };
}
