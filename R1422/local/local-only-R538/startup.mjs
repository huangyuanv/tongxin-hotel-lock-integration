import {receiptPort as reviewedReceiptPort} from '../R1082/port.mjs';
import {journal as isolatedPreviewJournal} from './preview-journal.mjs';
import {fileURLToPath as previewPath} from 'node:url';
import {connectCode} from './diag/connect.mjs'
import {verifyIdentity} from './diag/identity.mjs'
import {readHotelScope} from './diag/R445scope.mjs'
const issuerBuild='b956fab3052d2e36460dfe8d926e96391eccbff2fe4a59f741b4bc4975b1a4b5';
 class Diagnostic extends Error{}
 async function scopeQuery(query){try{return await query()}catch{throw new Diagnostic('scope-query-failed')}}
 function verifyRows(rows){
 if(!Array.isArray(rows))throw new Diagnostic('scope-invalid')
 if(!rows.length)throw new Diagnostic('scope-missing')
 if(rows.length!==1)throw new Diagnostic('scope-ambiguous')
 }
 function safeMessage(e){return e instanceof Diagnostic?e.message:'startup-failed'}
async function identityQuery(fn){try{return await fn()}catch{throw new Diagnostic('lab-identity-query-failed')}}
async function cleanup(fn,log){try{await fn()}catch{log('startup-cleanup-failed')}}
import {previewOnly} from './preview-only.mjs';
import {queryLog} from "./diag/sink.mjs";
const queryEvents=queryLog(new URL('./query-events.jsonl',import.meta.url),issuerBuild,line=>console.log(line));
import {preflight107} from './R52-BC/bind51/preflight107.mjs';
import {diagnostic} from './R52-BC/bind51/terminal97.mjs';
import {createPowerHistoryAuthorization} from './候选只读副本/app/src/application/powerHistoryAuthorization.ts';
import {scopedHandler} from './R52-BC/context13/context.mjs';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {createOriginalProductServer} from './本机酒店配置服务_待审核_20261216.mjs';
import {createTongxinProductApp} from './候选只读副本/app/src/application/createTongxinProduct.ts';
import {appendFileSync} from 'node:fs';
import {createEditableMaskedIssuerLogin} from './本机可编辑登录_独立草案_20261218/editable-login.mjs';
import {createOriginalSoftwareCardComposition} from './原软件实际发卡运行组合_待审核_20261218.mjs';
import {createConfirmed101LocalMappingSource} from './101既有确认映射本地来源_待审核_20261218.mjs';
import {createC02TransactionRunner} from './本机C02提交确认事务_待审核_20261218.mjs';
import {resolveExplicitPhysicalSession} from './本机发卡会话显式配置_待审核_20261218.mjs';
import {resolveOriginalProductPort} from './原软件同端口重启参数_待审核_20261218.mjs';
const originalPort=resolveOriginalProductPort(process.argv.slice(2));
const physicalSession=resolveExplicitPhysicalSession({args:process.argv.slice(2),stdinIsTTY:process.stdin.isTTY===true,stdoutIsTTY:process.stdout.isTTY===true});
const req=createRequire(new URL('../local-only-R453/运行环境/package.json',import.meta.url)),sql=req('mssql/msnodesqlv8');
const pool=new sql.ConnectionPool({connectionString:'Driver={ODBC Driver 13 for SQL Server};Server=localhost;Database=FixtureLab;Trusted_Connection=Yes;Encrypt=Yes;TrustServerCertificate=Yes;',connectionTimeout:5000,requestTimeout:12000});
// Explicit existing isolated test records. No manufacturer device registration or binding.
const hotelId=53,roomId=176,localIssuerId=29;
let app,product,composition,closed=false;
let shutdownPromise;
function close(){
 if(shutdownPromise)return shutdownPromise
 closed=true
 let resolve,reject
 shutdownPromise=new Promise((ok,no)=>{resolve=ok;reject=no})
 ;(async()=>{
  let failed=false
  try{composition?.close()}catch{failed=true}
  try{product?.employeeLeaseObserver.close()}catch{failed=true}
  try{if(app)await app.close()}catch{failed=true}
  try{await pool.close()}catch{failed=true}
  try{const {dropped}=await queryEvents.flush();if(dropped)console.error(JSON.stringify({event:"query-log-loss",dropped}))}catch{failed=true}
  if(failed)throw Error('shutdown-incomplete')
 })().then(resolve,reject)
 return shutdownPromise
}
function onShutdown(){close().catch(()=>{process.exitCode=1})}
try{
 const report=JSON.parse(await readFile(new URL('./C02存储正式安装结果_20261218.json',import.meta.url),'utf8'));
 const reconciliationReport=JSON.parse(await readFile(new URL('./C02_101读回与原子结果正式安装_20261218.json',import.meta.url),'utf8'));
 const cancellationReport=JSON.parse(await readFile(new URL('./明确未发送取消_隔离待审_20261218/C02明确未发送取消_正式安装结果_20261218.json',import.meta.url),'utf8'));
 if(reconciliationReport.installed!==true||reconciliationReport.commitAcknowledged!==true||cancellationReport.installed!==true||cancellationReport.commitAcknowledged!==true)throw Error('reviewed-storage-installation-required');
 for(const manifest of [reconciliationReport,cancellationReport])if(manifest.scope?.db!=='FixtureLab'||manifest.scope?.guid?.toUpperCase()!=='11111111-1111-4111-8111-111111111111'||Number(manifest.scope?.bad)!==0)throw Error('reviewed-storage-manifest-scope-mismatch');
 preflight107([report,reconciliationReport,cancellationReport],"FixtureLab","11111111-1111-4111-8111-111111111111");
 try{await pool.connect()}catch(e){throw new Diagnostic(connectCode(e))}
 const s=await identityQuery(async()=>(await pool.request().query("SELECT DB_NAME() db,CONVERT(varchar(36),database_guid) guid,(SELECT COUNT(*) FROM sys.database_files WHERE UPPER(physical_name) NOT LIKE 'C:%') bad FROM sys.database_recovery_status WHERE database_id=DB_ID()")).recordset[0]);
 verifyIdentity(s,"FixtureLab","11111111-1111-4111-8111-111111111111",Diagnostic);
 const readScope=()=>scopeQuery(async()=>(await pool.request().input('hotelId',hotelId).input('roomId',roomId).input('issuerId',localIssuerId).query("SELECT h.hotel_code FROM dbo.hotel h JOIN dbo.room r ON r.hotel_id=h.hotel_id JOIN dbo.tongxin_hotel_issuer_registry ir ON ir.hotel_id=h.hotel_id JOIN dbo.device issuer ON issuer.hotel_id=ir.hotel_id AND issuer.device_id=ir.local_issuer_id AND issuer.room_id IS NULL WHERE h.hotel_id=@hotelId AND r.room_id=@roomId AND r.room_no=N'101' AND ir.local_issuer_id=@issuerId AND DATALENGTH(ir.vendor_issuer_id)=DATALENGTH(N'ntq376ayE5w=') AND CONVERT(varbinary(max),ir.vendor_issuer_id)=CONVERT(varbinary(max),N'ntq376ayE5w=') AND DATALENGTH(ir.device_seq)=DATALENGTH(N'MNR632C41F62A5') AND CONVERT(varbinary(max),ir.device_seq)=CONVERT(varbinary(max),N'MNR632C41F62A5') AND DATALENGTH(issuer.device_no)=DATALENGTH(ir.device_seq) AND CONVERT(varbinary(max),issuer.device_no)=CONVERT(varbinary(max),ir.device_seq) AND DATALENGTH(ir.vendor_tenant_ref)=DATALENGTH(N'local-manufacturer-account-sha256:145d12a437e5b1fb7ccafc0db348799d9ce86210e59b19879aeb61a92271c549') AND CONVERT(varbinary(max),ir.vendor_tenant_ref)=CONVERT(varbinary(max),N'local-manufacturer-account-sha256:145d12a437e5b1fb7ccafc0db348799d9ce86210e59b19879aeb61a92271c549')")).recordset);
 const hotelCode=await readHotelScope(pool,readScope,Diagnostic);
 const reconciliationHash=n=>{const p=reconciliationReport.procedures?.find(x=>x.name===n);if(!p||!/^[a-f0-9]{64}$/i.test(p.definitionHash))throw Error('approved-reconciliation-hash-missing');return p.definitionHash};
 const hash=n=>{const p=report.procedures.find(x=>x.name===n);if(!p)throw Error('approved-procedure-hash-missing');return p.definitionHash};
 const mapping=createConfirmed101LocalMappingSource({hotelId,roomId,localIssuerId,runTransaction:createC02TransactionRunner({sql,pool}),assertEmployeeLease:i=>{if(product?.employeeLeaseObserver.current(i)?.active!==true)throw Error('employee-lease-required')},allowLocalRecordCreation:false});
 const makeReadDevice=db=>createPowerHistoryAuthorization(db,{operation:'read_device'});
 composition=createOriginalSoftwareCardComposition({linkReceiptInTransaction:reviewedReceiptPort,sql,pool,enableBindingRead:true,bindingOnly:true,onBindingObservation:queryEvents,onEmployeeStage90:(function stage96(stage){
 if(['closed','ports','scope','employee-check','employee-unconfirmed','lease'].includes(stage))
   console.error('issuer.employee.'+stage)
}),makeReadDevice,hotelId,roomId,localIssuerId,readConfirmedMapping:mapping,loginWithLocalMaskedInput:diagnostic(createEditableMaskedIssuerLogin({onSafeStage:event=>appendFileSync(new URL('./厂家登录输入阶段_安全日志_20261218.jsonl',import.meta.url),JSON.stringify({at:new Date().toISOString(),...event})+'\n','utf8')}),({stage,reason})=>console.log(JSON.stringify({stage,reason}))),onSafeAuthenticationStatus:status=>{try{console.log('厂家登录返回分类：'+status);}catch{}appendFileSync(new URL('./厂家登录返回分类_安全日志_20261218.jsonl',import.meta.url),JSON.stringify({at:new Date().toISOString(),status})+'\n','utf8')},procedureHashes:{acquire:hash('tongxin_acquire_card_v5'),sendIntent:hash('tongxin_send_intent_v5'),result:reconciliationHash('tongxin_record_dispatch_result_v6'),capture:reconciliationHash('tongxin_capture_expected101_v1'),recordReadback:reconciliationHash('tongxin_record_readback101_v1'),closeVerified:reconciliationHash('tongxin_close_verified101_v1'),cancel:cancellationReport.definitions.tongxin_cancel_explicit_unsent_v1,persistRead:hash('tongxin_persist_trusted_read_v1')},allowPhysicalExecution:false});
 const run=async(statement,params={})=>{const r=pool.request();for(const[k,v]of Object.entries(params))r.input(k,v);return r.query(statement)};
 const db={query:async(s,p)=>(await run(s,p)).recordset,run:async(s,p)=>(await run(s,p)).rowsAffected?.[0]??0};
 const previewLedger=isolatedPreviewJournal(previewPath(new URL('./isolated-preview-records/',import.meta.url)));
 product=createTongxinProductApp(db,{hotelId,hotelCode,...composition,previewLedger});
 app=createOriginalProductServer({port:originalPort,loginHotelCode:hotelCode,catalog:async()=>({source:'C02',hotelName:'101隔离联调',rooms:[]}),businessHandler:previewOnly(hotelId,scopedHandler(product.inspectionWrap(product.handler))),businessReadiness:()=>({ready:true,bindingOnly:true,scope:'C02_ORIGINAL_PRODUCT_COMPOSITION',...composition.runtimeReadiness()})});
 const a=await app.listen(),base=`http://127.0.0.1:${a.port}`;
 const page=await fetch(base+'/business'),ready=await fetch(base+'/api/product/readiness'),rooms=await fetch(base+`/api/hotels/${hotelId}/frontdesk/rooms`),login=await(await fetch(base+'/product-login.js')).text();
 if(page.status!==200||ready.status!==200||rooms.status!==401||!login.includes(hotelCode))throw Error('original-app-selftest-failed '+JSON.stringify({business:page.status,readiness:ready.status,rooms:rooms.status,loginCodeMatched:login.includes(hotelCode)}));
 const state118=composition.runtimeReadiness();(function check120(body,state){
 const flags=['physicalExecutionConfigured','hardwareConnectionVerified','cardExecutionEnabled','automaticCardActions']
 if(body?.scope!=='C02_ORIGINAL_PRODUCT_COMPOSITION'||body.ready!==true||
 [body,state].some(x=>x?.hostConfigured!==true||x.manufacturerConnection!=='not-probed'||typeof x.manufacturerAuthenticated!=='boolean'||flags.some(k=>x[k]!==false))||
 body.bindingOnly!==true||body.prewriteBlock!=='binding-only'||state.prewriteBlock!==body.prewriteBlock||body.manufacturerAuthenticated!==state.manufacturerAuthenticated)throw Error('startup-readiness-unconfirmed')
})(await ready.json(),state118); console.log(JSON.stringify({result:'PASS',base,business:page.status,readiness:ready.status,unauthenticatedRooms:rooms.status,hotelId,roomId,localIssuerId,check:'startup-http-only',physicalExecutionConfigured:state118.physicalExecutionConfigured,manufacturerAuthenticated:state118.manufacturerAuthenticated,hardwareConnectionVerified:state118.hardwareConnectionVerified,cardExecutionEnabled:state118.cardExecutionEnabled,manufacturerRequests:null,cardActions:null}));
 console.log(JSON.stringify({event:'issuer-service-ready',build:issuerBuild,pid:process.pid,diagnostic:typeof composition.issuerDiagnostic==='function'}));
 if(process.argv.includes('--selftest'))await close();else{console.log('原软件 C02 接入组合测试页：'+base+'/business');process.on('SIGINT',onShutdown);process.on('SIGTERM',onShutdown)}
}catch(e){await cleanup(close,console.error);console.error(JSON.stringify({event:'issuer-service-failed',build:issuerBuild,pid:process.pid,code:safeMessage(e)}));process.exitCode=1}




