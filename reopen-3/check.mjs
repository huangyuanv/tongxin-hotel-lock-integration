// Issue #3. Test-only HTTP composition. Never loads startup, a real SQL driver or a device.
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {readFileSync,mkdtempSync,readdirSync} from 'node:fs'
import {resolve,join,sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'

// Reject mixed snapshots, extra files and symlinks before importing any product module.
// The public archive uses only regular 100644 files.
function object(type,bytes){
 return createHash('sha1').update(type+' '+bytes.length+'\0').update(bytes).digest()
}
function tree(root){
 const files=readdirSync(root,{withFileTypes:true}).map(e=>{
  assert.ok(e.isDirectory()||e.isFile(),'unrecognized entry')
  const directory=e.isDirectory(),path=join(root,e.name)
  const hash=directory?tree(path):object('blob',readFileSync(path))
  return {sort:Buffer.from(e.name+(directory?'/':'')),data:Buffer.concat([
   Buffer.from((directory?'40000 ':'100644 ')+e.name+'\0'),hash])}
 })
 return object('tree',Buffer.concat(files.sort((a,b)=>a.sort.compare(b.sort)).map(x=>x.data)))
}
const root=resolve(process.argv[2]||'R1422')
const digest=tree(root).toString('hex')
const versions=new Map([
 ['ddbd7df3be3f53d5c35ee63d48de7a3fa549c62a','1e676ec'],
 ['57c8fd8ffa141587df108a530f4b8ec0af130358','3bfc076'],
 ['8cf4582a29ec5f2337e8f8cc04508636432e603d','reopen']
])
const version=versions.get(digest)
assert.ok(version,'use a clean export of R1422, without any generated logs')
const base=version==='1e676ec',follow=version==='reopen'
const dir=pathToFileURL(join(root,'local','local-only-R538')+sep)
const read=p=>readFileSync(new URL(p,dir),'utf8')
const startup=read('startup.mjs')
assert.ok(startup.includes('businessHandler:previewOnly(hotelId,scopedHandler(product.inspectionWrap(product.handler)))'))
assert.ok(startup.includes('enableBindingRead:true,bindingOnly:true')&&startup.includes('allowPhysicalExecution:false'))
assert.ok(!startup.includes('enablePreparationOnly:true'))
const {createOriginalProductServer}=await import(new URL('本机酒店配置服务_待审核_20261216.mjs',dir))
const {createOriginalSoftwareCardComposition}=await import(new URL('原软件实际发卡运行组合_待审核_20261218.mjs',dir))
const {createTongxinProductApp}=await import(new URL('候选只读副本/app/src/application/createTongxinProduct.ts',dir))
const {makeInspection}=await import(new URL('inspection/R537/compose.mjs',dir))
const {scopedHandler}=await import(new URL('R52-BC/context13/context.mjs',dir))
const {previewOnly}=await import(new URL('preview-only.mjs',dir))
const {journal}=await import(new URL('preview-journal.mjs',dir))
const now=1800000000000
Date.now=()=>now
const arrival=new Date(now-3600000).toISOString(),departure=new Date(now+3600000).toISOString()
const hotel='/api/hotels/53/',board=hotel+'frontdesk/',card=hotel+'room-card/',ready='/api/product/readiness'
const business={ready:true,frontdeskMode:'business',bindingOnly:false,hostConfigured:true,
 physicalExecutionConfigured:true,cardExecutionEnabled:true,automaticCardActions:false,
 manufacturerAuthenticated:true,hardwareConnectionVerified:true,reservationGate:true,writeScopeGate:true,prewriteBlock:null}
const counts=()=>({prepare:0,consume:0,policy:0,host:0,read:0,submit:0,readback:0})
const pathNames=['readiness','rooms','reviews','transition','evidence-preview','evidence-confirm','read-guest-card','confirm','operation']
const allowed=new Set([ready,board+'rooms',board+'transition',...['reviews','evidence-preview','evidence-confirm','read-guest-card','confirm'].map(k=>card+k)])
let external=0
function forbidden(){external++;throw Error('unexpected test boundary')}
const journalDir=mkdtempSync(join(tmpdir(),'issue3-reopen-'))
function syntheticDB(entry,audit,state){
 const staff={hotel_id:53,credential_id:2,session_id:3,staff_no:'fixture',provider_id:'local',
  expires_at:departure,cred_status:'active',must_change:false}
 const stay={stay_id:'synthetic-stay',arrival_at:arrival,departure_at:departure}
 state.stay=stay
 state.staff=staff
 let occupied=entry==='room'
 return {
  async query(sql,p){
   if(p?.tokenHash||sql.includes('FROM dbo.staff_session s JOIN dbo.credential c'))return [staff]
   if(sql.includes('FROM dbo.credential AS c'))return [{...staff,status:'active',cred_hotel_id:53,
    card_type:'guest',role_template_id:4,allowed_ops:state.denyIssue?'["view_frontdesk","extend_stay"]':'["issue_card","view_frontdesk","checkin_guest"]',need_approval:'[]'}]
   if(sql.includes('FROM dbo.room AS r'))return [{room_id:176,room_no:'101',room_status:'normal'}]
   if(sql.includes('INSERT dbo.room_stay(')){
    assert.ok(!occupied);assert.deepEqual([p.hotelId,p.roomId,p.revision,p.actorId,p.action],[53,176,3,2,'checkin'])
    assert.deepEqual([p.guestLabel,p.arrival,p.departure],['合成',arrival,departure])
    occupied=true;stay.stay_id=p.stayId;return [{event_id:p.eventId}]
   }
   if(sql.includes('FROM dbo.room r JOIN dbo.floor'))return [{room_id:176,room_no:'101',room_status:'normal',
    housekeeping:'clean',type_name:'fixture',floor_name:'1',building_name:'A',
    ...(occupied?{revision:4,guest_label:'合成',...stay}:{revision:3})}]
   if(sql.includes('FROM dbo.room_stay'))return occupied?[{frontdesk_revision:4,...stay}]:[]
   if(sql.includes('FROM dbo.card_review'))return []
   if(sql.includes('FROM dbo.audit_log a')&&sql.includes('a.request_id=@operationId')){
    state.statusReads++
    return audit.filter(r=>r.id===p.operationId&&r.actor===p.actorId&&r.hotel===p.hotelId).reverse()
   }
   return forbidden()
  },
  async run(sql,p){
   if(String(p?.action).startsWith('card.issue_')){
    const detail=JSON.parse(p.detailJson)
    assert.equal(detail.vendor,'tongxin')
    assert.deepEqual([p.hotelId,p.actorCredentialId,p.targetId],[53,2,'176'])
    audit.push({hotel:p.hotelId,actor:p.actorCredentialId,target_id:p.targetId,id:p.requestId,
     action:p.action,reason:detail.reason,occurred_at:arrival})
   }
   return 1
  }
 }
}
function originalPorts(){
 return createOriginalSoftwareCardComposition({
  hotelId:53,roomId:176,localIssuerId:29,enableBindingRead:true,bindingOnly:true,allowPhysicalExecution:false,
  sql:{Transaction:forbidden,Request:forbidden,ISOLATION_LEVEL:{SERIALIZABLE:1}},pool:{},
  procedureHashes:Object.fromEntries('acquire sendIntent result capture cancel recordReadback closeVerified persistRead'.split(' ').map(k=>[k,'a'.repeat(64)])),
  makeReadDevice:forbidden,loginWithLocalMaskedInput:forbidden,onBindingObservation:forbidden,
  request:forbidden,writeRequest:forbidden,linkReceiptInTransaction:forbidden,readConfirmedMapping:forbidden
 })
}
function syntheticPorts(mode,count){
 const handles=new Map()
 return {
  makeInspection:access=>makeInspection({access,hotelId:53,roomId:176,localIssuerId:29,live:()=>false}),
  previewBlock:()=>undefined,issueReadinessFor:(identity,originalBinding)=>Object.freeze({...business,identity,originalBinding}),
  issuerSelectionRead:{selectedFor:async()=>29,grantSelectedFor:async()=>29},
  evidencePreparation:{
   prepare:async i=>{
    assert.equal(i.mode,'PREPARE_ONLY')
    const handle=Object.freeze({})
    handles.set(i.operationId,handle)
    return {mode:'PREPARE_ONLY',assertCurrent(){},handle,localDeviceId:7,localIssuerId:29,expiresAt:now+60000}
   },
   confirm:async(handle,action)=>{
    assert.ok([...handles.values()].includes(handle))
    assert.equal(action,'CONFIRM_ROOM_LOCK_AND_SINGLE_GUEST_POLICY');count.policy++
   }
  },
  physicalEvidence:{confirmCurrent:async({identity,handle})=>{
   assert.equal(handles.get(identity.operationId),handle)
   return {operationId:identity.operationId,localIssuerId:29,localDeviceId:7,sourceRef:'test-only',nonceRef:'test-only-nonce'}
  }},
  issueHost:{prepare:async i=>{
   assert.ok(handles.has(i.operationId));count.host++
   return {hotelId:53,roomId:176,roomIds:[176],newEncryptedCard:false,cardEvidenceState:'read-required',validUntil:now+45000,
    readGuestCard:async(_c,recheck)=>{
     count.read++;await recheck()
     return Object.freeze({state:'guest-card-read-current',validUntil:now+30000,cardNumberOmitted:true,automaticRetry:false})
    },
    execute:async(_c,recheck)=>{
     count.submit++;await recheck()
     if(mode==='lost-unknown')throw Error('missing synthetic host result')
     return {state:'issue-business-accepted',businessAccepted:true,automaticRetry:false,
      physicalCardWrittenVerified:false,physicalDoorOpenedVerified:false}
    }}
  }},
  issueReconciliation:{readback:async()=>{count.readback++;return forbidden()}}
 }
}
async function fixture(entry,mode){
 const outer=mode==='default',count=counts(),audit=[],calls=[],probes=[]
 const state={level:'business',statusReads:0}
 const db=syntheticDB(entry,audit,state)
 const ports=outer?originalPorts():syntheticPorts(mode,count)
 const log=journal(journalDir)
 const options={hotelId:53,hotelCode:'fixture',...ports,
  previewLedger:{...log,consumeOnce:async r=>{count.consume++;return log.consumeOnce(r)}},
  evidencePreparation:{...ports.evidencePreparation,prepare:async i=>{count.prepare++;return ports.evidencePreparation.prepare(i)}}
 }
 if(outer)options.evidencePreparation.confirm=async(...args)=>{count.policy++;return ports.evidencePreparation.confirm(...args)}
 if(outer)options.issueHostFactory=p=>{
  const original=ports.issueHostFactory(p)
  return {...original,prepare:async(...a)=>{count.host++;return original.prepare(...a)}}
 }
 const product=createTongxinProductApp(db,options)
 const handler=scopedHandler(product.inspectionWrap(product.handler))
 const app=createOriginalProductServer({port:0,catalog:forbidden,loginHotelCode:'fixture',
  businessHandler:outer?previewOnly(53,handler):handler,
  businessReadiness:()=>outer?{ready:true,bindingOnly:true,scope:'C02_ORIGINAL_PRODUCT_COMPOSITION',...ports.runtimeReadiness()}:
   state.level==='business'?business:state.level==='unknown'?{ready:true}:{ready:true,frontdeskMode:state.level}})
 const url='http://127.0.0.1:'+(await app.listen()).port
 async function send(path,body,probe=false){
  const key=path.split('/').at(-1).split('?')[0]
  if(key==='operation')assert.ok(audit.some(r=>path===card+'operation?operationId='+r.id))
  else assert.ok(allowed.has(path),'unexpected route')
  const method=body===undefined?'GET':'POST'
  assert.equal(method,['rooms','readiness','operation','reviews'].includes(key)?'GET':'POST')
  const response=await fetch(url+path,{method,body:JSON.stringify(body),headers:{
   origin:url,authorization:'Bearer synthetic_only_fixture','content-type':'application/json'},redirect:'error',signal:AbortSignal.timeout(5000)})
  const value=await response.json()
  const code=response.status
  ;(probe?probes:calls).push({key,code,reason:value.error})
  if(path===ready&&outer){
   assert.equal(value.bindingOnly,true);assert.equal(value.cardExecutionEnabled,false)
   assert.equal(value.physicalExecutionConfigured,false);assert.equal(value.automaticCardActions,false)
   assert.equal(value.reservationGate,'fixed-denial');assert.equal(value.writeScopeGate,'fixed-denial')
  }
  if(key==='confirm'){
   assert.equal(code,200);assert.equal(value.state,'needs_review');assert.equal(value.retryAllowed,false)
   assert.equal(value.physicalCardWrittenVerified,false)
   assert.equal(value.businessAccepted,mode==='lost-unknown'?undefined:true)
   assert.equal(value.reason,mode==='lost-unknown'?'tongxin_result_unconfirmed_no_retry':'issue-business-accepted')
   assert.equal(value.requestNotSent,false);assert.equal(value.cardMayBeModified,true)
   assert.equal(audit.length,2);assert.ok(audit.every(a=>a.id===body.operationId))
  }
  if(key==='operation'){
   assert.equal(value.known,true);assert.equal(value.state,'pending');assert.equal(value.verdict,'pending')
   assert.equal(value.retryAllowed,false);assert.equal(value.physicalCardWrittenVerified,false)
   assert.equal(value.businessOutcome,mode==='lost-unknown'?'unknown':'business-accepted')
  }
  return {code,value}
 }
 async function independent(){
  if(follow&&mode.startsWith('lost-')){
   // Independent probes after the UI has finished. Neither a second confirmation nor a write.
   const {stay,staff}=state
   const duplicate=await send(card+'evidence-preview',{roomId:176,expectedStayId:stay.stay_id,
    expectedRevision:4,requestRef:randomUUID()},true)
   assert.equal(duplicate.code,403)
   assert.equal(duplicate.value.error,'tongxin_preview_scope_hold')
   const check=async expected=>{
    const {code,value}=await send(card+'reviews',undefined,true)
    assert.equal(code,200)
    assert.deepEqual(value.issueHolds||[],expected)
    assert.deepEqual(value.items,[])
    if(!expected[0]?.operationId)assert.ok(!JSON.stringify(value).includes(audit[0].id))
   }
   const same={roomId:176,stayId:stay.stay_id}
   staff.session_id=5
   await check([same])
   staff.credential_id=6
   await check([same])
   staff.credential_id=2;staff.session_id=3
   state.denyIssue=true
   await check([])
   state.denyIssue=false
   await check([{...same,operationId:audit[0].id}])
   stay.stay_id='different-stay'
   await check([])
   return
  }
  if(!outer)return
  const save={roomId:176,revision:3,action:'checkin',confirmed:true,stay:{guestLabel:'合成',arrival,departure}}
  const prepare={roomId:176,expectedStayId:'synthetic-stay',expectedRevision:4,requestRef:randomUUID()}
  const policy={operationId:randomUUID(),previewRef:randomUUID(),requestRef:randomUUID(),confirmation:'CONFIRM_ROOM_LOCK_AND_SINGLE_GUEST_POLICY'}
  const first=entry==='checkin'?await send(board+'transition',save,true):await send(card+'evidence-preview',prepare,true)
  assert.equal(first.code,403)
  assert.equal(first.value.error,entry==='checkin'?'query_only_route_disabled':'tongxin_preview_disabled')
  const next=await send(card+'evidence-confirm',policy,true)
  assert.equal(next.code,403);assert.equal(next.value.error,'query_only_route_disabled')
 }
 return {calls,count,audit,probes,state,independent,send,
  async close(){app.server.closeAllConnections();await app.close();if(outer)ports.close()}}
}

// Page counters and actual service calls are checked separately.
const modes=['default','synthetic',...base?[]:[
 'stale-read','stale-write','late-read','late-write','lost-reply','lost-body','lost-unknown',
 ...follow?['lost-slow-list','lost-no-list']:[]]]
const cases=['checkin','room'].flatMap(entry=>modes.map(mode=>[entry,mode]))
function verify(tx,entry,mode,result){
 const {calls,count,audit,probes,state}=tx
 const checkin=entry==='checkin',outer=mode==='default'
 const lost=mode.startsWith('lost-'),stale=mode.startsWith('stale-'),late=mode.startsWith('late-')
 const write=mode.endsWith('-write')
 const total=pathNames.map(k=>calls.filter(c=>c.key===k).length)
 const save=checkin&&(!outer||base)?1:0
 const previews=outer?Number(!checkin&&base):stale?2:1
 const approved=outer||base||mode==='synthetic'?0:previews
 const reads=lost?1:write?approved:0
 const expected=[save,previews,approved,reads,Number(lost)]
 assert.deepEqual(total.slice(3,8),expected,'unexpected page POST')
 assert.deepEqual(Object.values(count),[outer?0:previews,approved,approved,approved,reads,Number(lost),0])
 const posts=calls.filter(c=>!['rooms','reviews','readiness','operation'].includes(c.key))
 if(!outer)assert.ok(posts.every(p=>p.code===200))
 else{
  assert.ok(posts.every(p=>p.code===403))
  if(base)assert.equal(posts[0].reason,checkin?'query_only_route_disabled':'tongxin_preview_disabled')
  assert.equal(probes.length,2)
 }
 assert.equal(result.extra,0,'outdated or delayed action added requests')
 assert.equal(result.replay,0,'reopen sent a POST')
 assert.equal(total.at(-1),Number(lost))
 if(lost){
  assert.deepEqual(audit.map(a=>a.action),['card.issue_started','card.issue_needs_review'])
  assert.equal(audit[1].reason,mode==='lost-unknown'?'tongxin_result_unconfirmed_no_retry':'issue-business-accepted')
  assert.equal(state.statusReads,1)
  assert.equal(result.pending,true)
  assert.equal(result.query,true)
  const expectedView={hold:follow,prepare:!follow,reference:follow}
  assert.deepEqual(result.dialog,expectedView)
  const missing=mode==='lost-no-list'
  assert.deepEqual(result.reload,missing?{hold:true,prepare:false,reference:false}:expectedView)
  if(follow)assert.equal(result.side,true)
  if(mode==='lost-slow-list')assert.equal(result.waited,true)
  if(missing)assert.equal(result.unavailable,true)
  assert.equal(result.dialogCalls,0)
  assert.deepEqual(result.auto,['readiness','readiness','rooms','reviews'])
  assert.equal(result.manual,!follow||missing)
  assert.equal(probes.length,follow?6:0)
 }else assert.equal(audit.length,0)
 if(stale||late)assert.equal(result.blocked,true)
 if(outer||base)assert.equal(result.reachable,false)
 assert.equal(external,0)
 const summary=entry+'/'+mode+'  HTTP '+total.join('/')+'  app '+Object.values(count).join('/')+
  '  probes '+(probes.map(p=>p.key+':'+p.code+(p.reason?':'+p.reason:'')).join(',')||'-')+'  result '+JSON.stringify(result)
 return summary
}
const shell=readFileSync(new URL('./page.html',import.meta.url),'utf8')
 .replace('__CASES__',JSON.stringify(cases)).replace('__TIME__',String(now)).replace('__BASE__',String(base))
const js=read('候选只读副本/web/software-connection.js')+'\n;\n'+read('候选只读副本/web/product-login.js')
const prefix='/'+randomUUID()+'/'
const finished=Promise.withResolvers()
let origin,opened=false,active,seen=0,failed=false
const bridge=createServer(async(req,res)=>{
 function send(type,data){
  res.setHeader('Content-Type',type+'; charset=utf-8');res.setHeader('Cache-Control','no-store')
  res.setHeader('Referrer-Policy','no-referrer');res.end(data)
 }
 try{
  assert.equal(req.headers.host,new URL(origin).host)
  if(req.method==='GET'&&req.url===prefix&&!opened){opened=true;return send('text/html',shell)}
  assert.ok(opened)
  if(req.method==='GET'&&req.url===prefix+'client.js')return send('text/javascript',js)
  if(req.method==='GET'&&req.url==='/favicon.ico'){res.writeHead(204);return res.end()}
  assert.equal(req.method,'POST');assert.equal(req.url,prefix+'action')
  assert.equal(req.headers.origin,origin);assert.equal(req.headers['content-type'],'application/json')
  let raw=''
  for await(const chunk of req){raw+=chunk;assert.ok(raw.length<8192)}
  const msg=JSON.parse(raw)
  const [entry,mode]=cases[seen]
  assert.equal(msg.tag,entry+'/'+mode)
  if(msg.begin){
   assert.ok(!active)
   active=await fixture(entry,mode)
   return send('application/json','{}')
  }
  assert.ok(active)
  if(msg.failure)throw Error('page: '+msg.failure.slice(0,120))
  if(msg.end){
   await active.independent()
   const summary=verify(active,entry,mode,msg.result)
   await active.close();active=null
   seen++;console.log('PASS',summary)
   send('application/json',JSON.stringify({summary}))
   if(seen===cases.length)finished.resolve()
   return
  }
  if(msg.level){
   assert.notEqual(mode,'default')
   assert.ok(['business','query-only','unknown'].includes(msg.level))
   active.state.level=msg.level
   return send('application/json','{}')
  }
  return send('application/json',JSON.stringify(await active.send(msg.path,msg.body)))
 }catch(e){
  if(!failed){console.error(cases[seen]?.join('/'),e.stack?.split('\n').slice(0,14).join('\n'));failed=true}
  res.writeHead(400);res.end()
  finished.reject(Error('stopped'))
 }
})
await new Promise((ok,no)=>{bridge.once('error',no);bridge.listen(0,'127.0.0.1',ok)})
origin='http://127.0.0.1:'+bridge.address().port
console.log('R1422',version,digest,'cases',cases.length)
console.log('Open once within 120s: '+origin+prefix)
const timeout=setTimeout(()=>finished.reject(Error('browser timeout')),120000)
try{
 await finished.promise
 assert.equal(seen,cases.length)
 assert.equal(tree(root).toString('hex'),digest)
 assert.equal(external,0)
 console.log('Done',seen,'cases. No vendor, database connection or device.')
}catch{process.exitCode=1}
finally{
 clearTimeout(timeout)
 if(active)await active.close()
 bridge.close();bridge.closeAllConnections()
}
