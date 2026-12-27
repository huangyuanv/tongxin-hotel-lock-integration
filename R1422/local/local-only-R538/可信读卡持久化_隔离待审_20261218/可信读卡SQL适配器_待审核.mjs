import {types} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
const fields=['hotelId','roomId','actorId','sessionId','operationId','cardNo','readStartedAt','validUntil'];
const guid=x=>typeof x==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x);
const unavailable=()=>Error('trusted-read-persist-unavailable-no-retry');
// Host-private only. Never reads a card or creates reservation/authorization.
// approvedDefinitionHash is SHA256(OBJECT_DEFINITION(proc), UTF8), not DDL file SHA.
export function createSqlTrustedReadPersistence({enabled=false,sql,pool,approvedDefinitionHash,now=Date.now}={}){
 if(enabled!==true||typeof sql?.Transaction!=='function'||typeof sql?.Request!=='function'||!sql.BigInt||!sql.UniqueIdentifier||typeof sql.NVarChar!=='function'||typeof sql.DateTime2!=='function'||!pool||typeof now!=='function'||!/^[a-f0-9]{64}$/i.test(approvedDefinitionHash??''))throw unavailable();
 const attempted=new Set();
 
 async function checkTarget(currentRequest){
   const gate=await currentRequest.query("SELECT DB_NAME() db,CONVERT(varchar(36),database_guid) guid,(SELECT COUNT(*) FROM sys.database_files WHERE UPPER(physical_name) NOT LIKE 'C:%') bad,OBJECT_DEFINITION(OBJECT_ID(N'dbo.tongxin_persist_trusted_read_v1',N'P')) definition FROM sys.database_recovery_status WHERE database_id=DB_ID()");
   if(gate.recordset?.length!==1)throw unavailable();const g=gate.recordset[0];
   if(g.db!=='FixtureLab'||g.guid?.toUpperCase()!=='11111111-1111-4111-8111-111111111111'||Number(g.bad)!==0||typeof g.definition!=='string'||createHash('sha256').update(g.definition,'utf8').digest('hex')!==approvedDefinitionHash.toLowerCase())throw unavailable();
 }
 async function preflight(signal){
  if(signal?.aborted)throw unavailable()
  const req=new sql.Request(pool)
  const cancel=()=>{try{req.cancel()}catch{}}
  signal?.addEventListener('abort',cancel,{once:true})
  try{await checkTarget(req);if(signal?.aborted)throw unavailable();return true}
  catch{throw Error('trusted-read-storage-not-ready')}
  finally{signal?.removeEventListener('abort',cancel)}
 }
 return Object.freeze(Object.assign(persistTrustedRead,{preflight}))
 async function persistTrustedRead(raw,signal){
  if(!raw||types.isProxy(raw)||Object.getPrototypeOf(raw)!==Object.prototype)throw unavailable();
  const ds=Object.getOwnPropertyDescriptors(raw);
  if(Reflect.ownKeys(ds).length!==fields.length||fields.some(k=>!ds[k]||!Object.hasOwn(ds[k],'value')))throw unavailable();
  const input=Object.freeze(Object.fromEntries(fields.map(k=>[k,ds[k].value])));
  const at=now();
  if(!Number.isSafeInteger(at)||['hotelId','roomId','actorId','sessionId'].some(k=>!Number.isSafeInteger(input[k])||input[k]<1)||!guid(input.operationId)||typeof input.cardNo!=='string'||!/^[0-9a-f]{1,64}$/i.test(input.cardNo)||!Number.isSafeInteger(input.readStartedAt)||input.readStartedAt<0||input.readStartedAt>at||!Number.isSafeInteger(input.validUntil)||input.validUntil<=at||input.validUntil>input.readStartedAt+120000||input.validUntil>253402300799999||signal?.aborted)throw unavailable();
  const key=JSON.stringify([input.hotelId,input.operationId.toLowerCase()]);if(attempted.has(key))throw unavailable();attempted.add(key);
  const readRef=randomUUID(),tx=new sql.Transaction(pool);let begun=false,rolled=false,commitStarted=false,committed=false,currentRequest;
  tx.on('rollback',()=>{rolled=true;});
  const abort=()=>{try{currentRequest?.cancel();}catch{}};
  signal?.addEventListener('abort',abort,{once:true});
  const alive=()=>{if(signal?.aborted||now()>=input.validUntil)throw unavailable();};
  try{
   alive();await tx.begin();begun=true;alive();
   currentRequest=new sql.Request(tx);
   await checkTarget(currentRequest);
   alive();currentRequest=new sql.Request(tx);
   for(const k of ['hotelId','roomId','actorId','sessionId'])currentRequest.input(k[0].toUpperCase()+k.slice(1),sql.BigInt,input[k]);
   currentRequest.input('OperationId',sql.UniqueIdentifier,input.operationId);currentRequest.input('ReadRef',sql.UniqueIdentifier,readRef);
   currentRequest.input('CardNo',sql.NVarChar(128),input.cardNo);
   currentRequest.input('ReadStartedAt',sql.DateTime2(7),new Date(input.readStartedAt));currentRequest.input('ValidUntil',sql.DateTime2(7),new Date(input.validUntil));
   const result=await currentRequest.execute('dbo.tongxin_persist_trusted_read_v1');alive();
   if(result.recordset?.length!==1)throw unavailable();const r=result.recordset[0];
   if(String(r.read_ref).toLowerCase()!==readRef.toLowerCase()||String(r.operation_id).toLowerCase()!==input.operationId.toLowerCase()||['hotelId','roomId','actorId','sessionId'].some(k=>String(r[k.replace(/[A-Z]/g,c=>'_'+c.toLowerCase())])!==String(input[k]))||!(r.expires_at instanceof Date)||r.expires_at.getTime()!==input.validUntil)throw unavailable();
   alive();currentRequest=null;commitStarted=true;await tx.commit();committed=true;
   // Cancellation/expiry after committed storage still must not enable preparation.
   alive();return Object.freeze({committed:true,sameOperationVerified:true,readRef,validUntil:input.validUntil,automaticRetry:false});
  }catch{
   if(begun&&!rolled&&!commitStarted){try{await tx.rollback();}catch{throw Error('trusted-read-rollback-unknown-no-retry');}}
   throw Error(committed?'trusted-read-committed-but-unavailable-no-retry':commitStarted?'trusted-read-commit-unknown-no-retry':'trusted-read-persist-unavailable-no-retry');
  }finally{currentRequest=null;signal?.removeEventListener('abort',abort);}
 };
}
