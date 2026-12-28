// Issue #3. Offline negative controls. Only synthetic staff, stays, mapping and tokens.
// No product launcher, real SQL connection, vendor login or device is used.
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {mkdtempSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

// Check the same sixteen source files in either reviewed snapshot. Never import startup.mjs.
const dir=new URL('../R1422/local/local-only-R538/',import.meta.url)
const reviewed=[
 'startup.mjs',
 'query-only.mjs',
 'preview-only.mjs',
 'preview-journal.mjs',
 'R52-BC/context13/context.mjs',
 '本机酒店配置服务_待审核_20261216.mjs',
 '原软件实际发卡运行组合_待审核_20261218.mjs',
 '延迟准备读卡发卡桥_隔离草案_20261217.mjs',
 '写前授权范围待证_隔离草案_20261218/写前范围待证门禁_未接线.mjs',
 '候选只读副本/web/software-connection.js',
 '候选只读副本/web/product-login.js',
 '候选只读副本/app/src/api/server.ts',
 '候选只读副本/app/src/api/hotelScopedApp.ts',
 '候选只读副本/app/src/application/createTongxinProduct.ts',
 '候选只读副本/app/src/application/tongxinCardDesk.ts',
 '候选只读副本/app/src/application/currentIssueEmployee.ts'
]
function sourceDigest(){
 const sum=createHash('sha256')
 for(const f of reviewed)sum.update(createHash('sha256').update(readFileSync(new URL(f,dir))).digest())
 return sum.digest('hex')
}
const versions=new Map([
 ['83072d4101953fe59f3c6ae649a3722e2c125a7f7ebce000592584ef95999ef4','3fdd91b'],
 ['1a0e7aa218ceae1a5cce3ebd86cd2a35ec379df6c8273b9907a9b9837ddc593c','a73fa4e']
])
const revision=versions.get(sourceDigest())
assert.ok(revision,'use an unchanged R1422 export of 3fdd91b or a73fa4e')
const {createApp}=await import('../R1422/local/local-only-R538/候选只读副本/app/src/api/server.ts')
const {createTongxinProductApp}=await import('../R1422/local/local-only-R538/候选只读副本/app/src/application/createTongxinProduct.ts')
const {createOriginalProductServer}=await import('../R1422/local/local-only-R538/本机酒店配置服务_待审核_20261216.mjs')
const {createOriginalSoftwareCardComposition}=await import('../R1422/local/local-only-R538/原软件实际发卡运行组合_待审核_20261218.mjs')
const {previewOnly}=await import('../R1422/local/local-only-R538/preview-only.mjs')
const {queryOnly}=await import('../R1422/local/local-only-R538/query-only.mjs')
const {journal}=await import('../R1422/local/local-only-R538/preview-journal.mjs')
const {scopedHandler}=await import('../R1422/local/local-only-R538/R52-BC/context13/context.mjs')

const current=revision==='a73fa4e'
// One fresh temporary directory per run. Only the last row writes two synthetic preview markers.
const records=mkdtempSync(join(tmpdir(),'synthetic-entry-3-'))

const fixed=1800000000000
Date.now=()=>fixed
const departure=new Date(fixed+3600000).toISOString(),arrival=new Date(fixed-3600000).toISOString()
const front='/api/hotels/53/frontdesk/',card='/api/hotels/53/room-card/'
const save={roomId:176,revision:3,action:'checkin',confirmed:true,stay:{guestLabel:'合成',arrival,departure}}
const preview=()=>({roomId:176,requestRef:randomUUID(),expectedStayId:'synthetic-stay',expectedRevision:4})
const confirmation=({requestRef=randomUUID(),operationId=randomUUID(),previewRef=randomUUID()}={})=>
 ({requestRef,operationId,previewRef,confirmation:'CONFIRM_ROOM_LOCK_AND_SINGLE_GUEST_POLICY'})
const launcher=readFileSync(new URL('startup.mjs',dir),'utf8')
assert.ok(launcher.includes('businessHandler:previewOnly(hotelId,scopedHandler(product.inspectionWrap(product.handler)))'))
assert.ok(launcher.includes('enableBindingRead:true,bindingOnly:true') && launcher.includes('allowPhysicalExecution:false'))
assert.ok(!launcher.includes('enablePreparationOnly:true'))
let external=0
function forbidden(){external++;throw Error('outside the synthetic test')}
function syntheticDatabase(mode){
 const person={hotel_id:53,credential_id:2,session_id:3,staff_no:'synthetic',provider_id:'local',
  expires_at:departure,cred_status:'active',must_change:false}
 const stay={stay_id:'synthetic-stay',arrival_at:arrival,departure_at:departure}
 const allowed=['view_frontdesk','checkin_guest']
 if(mode!=='no-issue-role')allowed.push('issue_card')
 return {
  async query(sql,args){
   if(args?.tokenHash||sql.includes('FROM dbo.staff_session s JOIN dbo.credential c'))return [person]
   if(sql.includes('FROM dbo.credential AS c'))return [{...person,status:'active',cred_hotel_id:53,
    card_type:'guest',role_template_id:4,allowed_ops:JSON.stringify(allowed),need_approval:'[]'}]
   if(sql.includes('FROM dbo.room AS r'))return [{room_id:176,room_no:'101',room_status:'normal'}]
   if(sql.includes('FROM dbo.room r JOIN dbo.floor'))return [{room_id:176,room_no:'101',room_status:'normal',
    housekeeping:'clean',type_name:'fixture',floor_name:'1',building_name:'A',
    ...(mode==='checkin'?{revision:3}:{revision:4,guest_label:'合成',...stay})}]
   if(sql.includes('FROM dbo.room_stay') && mode!=='checkin')return [{frontdesk_revision:4,...stay}]
   return forbidden()
  },
  async run(){return 1} // synthetic audit sink only
 }
}
async function call(origin,path,body){
 const response=await fetch(origin+path,{method:body===undefined?'GET':'POST',redirect:'error',
  headers:{origin,authorization:'Bearer synthetic_only_fixture','content-type':'application/json'},
  body:JSON.stringify(body),signal:AbortSignal.timeout(4000)})
 const value=await response.json()
 return {code:response.status,reason:value.error??'-',value}
}
async function generic(){
 // Use the default routing factory without frontDesk or cardDesk, not a launch command.
 const server=createServer(createApp(syntheticDatabase('generic')))
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)})
 try{
  const origin='http://127.0.0.1:'+server.address().port
  for(const [path,body] of [[front+'rooms'],[front+'transition',save],[card+'evidence-preview',preview()],
   [card+'evidence-confirm',confirmation()],['/api/product/readiness']]){
   const r=await call(origin,path,body)
   assert.deepEqual([r.code,r.reason],[404,'not_found'])
   console.log('PASS generic',path.split('/').at(-1),r.code,r.reason)
  }
 }finally{server.closeAllConnections();await new Promise(ok=>server.close(ok))}
}

// POST requests reaching the inner handler, selection, mapping reads, prepare,
// ledger register, mark reviewed, consume, policy, host. Independent HTTP probes only.
const outer=[403,'query_only_route_disabled','-','0/0/0/0/0/0/0/0/0']
const expected={
 checkin:outer,query:outer,'independent-confirm':outer,
 default:[403,'tongxin_preview_disabled','-','1/0/0/0/0/0/0/0/0'],
 'no-issue-role':[403,'op_not_permitted','-','1/0/0/0/0/0/0/0/0'],
 'mapping-drift':[403,'evidence_preparation_unavailable','mapping-changed','1/1/2/0/0/0/0/0/0'],
 'no-login':[403,'evidence_preparation_unavailable','local-manufacturer-login-required','1/1/2/1/0/0/0/0/0'],
 'synthetic-preview':[200,'-','-','1/1/2/1/1/1/0/0/0']
}
let readyChecks=0
async function compare(mode){
 const count={inner:0,select:0,mapping:0,prepare:0,register:0,review:0,consume:0,policy:0,host:0}
 let first='-'
 const preparationOnly=['no-issue-role','mapping-drift','no-login','synthetic-preview'].includes(mode)
 const blocked=(reason)=>{if(first==='-')first=reason}
 const composition=createOriginalSoftwareCardComposition({
  hotelId:53,roomId:176,localIssuerId:29,enableBindingRead:true,bindingOnly:true,
  allowPhysicalExecution:false,enablePreparationOnly:preparationOnly,
  sql:{Transaction:forbidden,Request:forbidden,ISOLATION_LEVEL:{SERIALIZABLE:1}},pool:{},
  procedureHashes:Object.fromEntries('acquire sendIntent result capture cancel recordReadback closeVerified persistRead'.split(' ').map(k=>[k,'a'.repeat(64)])),
  makeReadDevice:forbidden,loginWithLocalMaskedInput:forbidden,onBindingObservation:forbidden,
  request:forbidden,writeRequest:forbidden,linkReceiptInTransaction:forbidden,
  readConfirmedMapping:async()=>{
   count.mapping++
   return Object.freeze({hotelId:53,roomId:176,roomNo:'101',localIssuerId:29,localDeviceId:7,
    vendorRoomId:'synthetic-room',vendorIssuerId:'synthetic-issuer',deviceSeq:'synthetic-seq',lockMac:'synthetic-lock',
    revision:mode==='mapping-drift'&&count.mapping===2?2:1})
  }
 })
 const log=journal(records)
 const observe=(name,fn)=>async(...args)=>{
  count[name]++
  try{return await fn(...args)}
  catch(e){blocked(['mapping-changed','local-manufacturer-login-required'].includes(e.message)?e.message:'other');throw e}
 }
 const chosen=composition.issuerSelectionRead,source=composition.evidencePreparation
 // Replace only the prepare result for the final, explicitly synthetic row.
 // No login is claimed. Even this row must not enter confirmation.
 const onlyFixture=async input=>{
  assert.equal(input.mode,'PREPARE_ONLY')
  return Object.freeze({mode:'PREPARE_ONLY',localDeviceId:7,localIssuerId:29,
   assertCurrent(){},handle:Object.freeze({}),expiresAt:fixed+30000})
 }
 const product=createTongxinProductApp(syntheticDatabase(mode),{
  hotelId:53,hotelCode:'fixture',...composition,
  issuerSelectionRead:{...chosen,selectedFor:observe('select',chosen.selectedFor.bind(chosen))},
  evidencePreparation:{prepare:observe('prepare',mode==='synthetic-preview'?onlyFixture:source.prepare.bind(source)),
   confirm:observe('policy',source.confirm.bind(source))},
  previewLedger:{...log,registerIssued:observe('register',log.registerIssued),
   markReviewed:observe('review',log.markReviewed),consumeOnce:observe('consume',log.consumeOnce)},
  issueHostFactory(ports){
   const host=composition.issueHostFactory(ports)
   return {...host,prepare:observe('host',host.prepare.bind(host))}
  }
 })
 const original=scopedHandler(product.inspectionWrap(product.handler))
 const inner=(req,res)=>{if(req.method==='POST')count.inner++;return original(req,res)}
 const restrict=mode==='query'?queryOnly:previewOnly
 const app=createOriginalProductServer({catalog:forbidden,port:0,businessHandler:restrict(53,inner),
  businessReadiness:()=>({ready:true,bindingOnly:true,scope:'C02_ORIGINAL_PRODUCT_COMPOSITION',...composition.runtimeReadiness()})})
 try{
  const origin='http://127.0.0.1:'+(await app.listen()).port
  const ready=await call(origin,'/api/product/readiness')
  assert.equal(ready.code,200)
  const bound=mode==='query'?'query-only':'preview-only'
  assert.equal(ready.value.frontdeskMode,current ? bound : undefined)
  assert.equal(ready.value.evidencePreviewDisabled,current ? !preparationOnly : undefined)
  assert.equal(ready.value.cardExecutionEnabled,false)
  assert.equal(ready.value.hardwareConnectionVerified,false)
  assert.equal(ready.value.physicalExecutionConfigured,false)
  assert.equal(ready.value.bindingOnly,true)
  assert.equal(ready.value.automaticCardActions,false)
  assert.equal(ready.value.prewriteBlock,'binding-only')
  assert.equal(ready.value.manufacturerAuthenticated,false)
  for(const key of ['reservationGate','writeScopeGate'])assert.equal(ready.value[key],'fixed-denial')
  assert.equal((await call(origin,front+'rooms')).code,200)
  const r=mode==='checkin'?await call(origin,front+'transition',save):
   mode==='independent-confirm'?await call(origin,card+'evidence-confirm',confirmation()):
    await call(origin,card+'evidence-preview',preview())
  let extra='-'
  if(mode==='synthetic-preview'){
   assert.equal(r.value.executionEnabled,false)
   const c=await call(origin,card+'evidence-confirm',confirmation(r.value))
   assert.equal(c.code,403)
   assert.equal(c.reason,'query_only_route_disabled')
   assert.equal(log.lookup(r.value.operationId).state,'reviewed')
   extra='independent-confirm-403'
  }
  const actual=[r.code,r.reason,first,Object.values(count).join('/')]
  assert.deepEqual(actual,expected[mode],mode)
  assert.equal(external,0)
  readyChecks++
  console.log('PASS',mode,...actual,extra)
 }finally{app.server.closeAllConnections();await app.close();composition.close()}
}
console.log('Source check',revision,reviewed.length)
await generic()
for(const mode of Object.keys(expected))await compare(mode)
assert.equal(external,0)
assert.equal(versions.get(sourceDigest()),revision)
assert.equal(readyChecks,8)
console.log('13 checks passed. No real SQL, vendor, card or field service used.')
