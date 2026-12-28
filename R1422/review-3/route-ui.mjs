// Browser comparison for #3. Only the product HTTP shell, controllers, routing
// and application run. All identities, time, storage and issue ports are local fixtures.
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {queryOnly} from '../local/local-only-R538/query-only.mjs'
import {previewOnly} from '../local/local-only-R538/preview-only.mjs'
import {createOriginalProductServer} from '../local/local-only-R538/本机酒店配置服务_待审核_20261216.mjs'
import {createOriginalSoftwareCardComposition} from '../local/local-only-R538/原软件实际发卡运行组合_待审核_20261218.mjs'

const read=name=>readFileSync(new URL(name,import.meta.url),'utf8')
const modes=['query','default','outer','after-board','query-after-board','missing','conflict','no-card',
 'server-veto','consent-query','consent-preview','late-query','late-preview','late-unknown','late-error','lost-proof','read-veto','write-veto','allowed']
const cases=['checkin','room'].flatMap(entry=>modes.map(mode=>[entry,mode]))
cases.push(['checkin','save-veto'])
const path='/api/product/readiness'
const business={ready:true,frontdeskMode:'business',bindingOnly:false,hostConfigured:true,
 physicalExecutionConfigured:true,cardExecutionEnabled:true,automaticCardActions:false,
 manufacturerAuthenticated:true,hardwareConnectionVerified:true,reservationGate:true,writeScopeGate:true,prewriteBlock:null}

function originalHold(bindingOnly=true,enablePreparationOnly=false){
 const forbidden=()=>{throw Error('unexpected integration call')}
 const names='acquire sendIntent result capture cancel recordReadback closeVerified persistRead'
 return createOriginalSoftwareCardComposition({
  procedureHashes:Object.fromEntries(names.split(' ').map(k=>[k,'a'.repeat(64)])),
  hotelId:53,roomId:176,localIssuerId:29,bindingOnly,enablePreparationOnly,enableBindingRead:true,allowPhysicalExecution:false,
  sql:{Transaction:forbidden,Request:forbidden,ISOLATION_LEVEL:{SERIALIZABLE:1}},pool:{},
  makeReadDevice:forbidden,readConfirmedMapping:forbidden,loginWithLocalMaskedInput:forbidden,
  request:forbidden,writeRequest:forbidden,onBindingObservation:forbidden,linkReceiptInTransaction:forbidden
 })
}

// Check browser observations against HTTP requests and independent counters
// from the application fixture. A refused HTTP request is not a policy call.
function verify({before,entry,mode,result,calls,count}){
 const old=before,check=entry==='checkin',outer=['query','default','outer'].includes(mode)
 const unknown=['missing','conflict'].includes(mode)
 const saved=check&&!outer&&mode!=='save-veto'&&(old||!unknown)
 const save=check&&(old||!outer&&!unknown)
 const hasCard=!check||saved
 const prepare=hasCard&&(old||!unknown&&!['query','default'].includes(mode))
 const asked=prepare&&(old||mode!=='query-after-board')
 const prepared=asked&&!['query','default','query-after-board'].includes(mode)
 const offer=prepared&&mode!=='server-veto'&&(old||!['outer','after-board','no-card','consent-query','consent-preview'].includes(mode))
 const requested=offer&&(old||!mode.startsWith('late-'))
 const accepted=requested&&!['outer','after-board','consent-query','consent-preview','late-query','late-preview','lost-proof'].includes(mode)
 const reading=mode==='write-veto',attemptedRead=reading||old&&mode==='read-veto'
 const want={save,prepare,offer,preview:prepared&&!offer}
 for(const [key,value] of Object.entries(want))assert.equal(result[key],value,key)
 assert.equal(result.savedNotice,saved,'saved notice')
 if(!old&&!['allowed','lost-proof'].includes(mode))assert.equal(result.limited,true,'missing limit explanation')
 if(!old&&mode!=='allowed'){assert.equal(result.read,false,'read offered');assert.equal(result.write,false,'write offered');assert.equal(result.settlement,false,'settlement offered')}
 const expected={
  transition:save&&(old||mode!=='save-veto')?[saved?200:403]:[],rooms:saved?[200,200]:[200],
  'evidence-preview':asked?[prepared?200:403]:[],
  'evidence-confirm':requested?[accepted?200:403]:[],
  'read-guest-card':attemptedRead?[reading?200:403]:[],confirm:old&&reading?[403]:[]
 }
 for(const [key,want] of Object.entries(expected))assert.deepEqual(calls[key]??[],want,key)
 assert.deepEqual(Object.values(count),[+prepared,+accepted,+accepted,+accepted,+reading,0,0],'app counters')
 const restoring=hasCard&&(mode.startsWith('late-')||mode.startsWith('consent-')||
  ['after-board','outer','server-veto'].includes(mode))
 assert.equal(calls.probe?.length??0,!old&&restoring?1:0,'independent restoration probe')
 const code=k=>calls[k]?.join(',')??'-'
 return entry+'/'+mode+' save='+code('transition')+' preview='+code('evidence-preview')+
  ' offered='+offer+' confirm='+code('evidence-confirm')+' read='+code('read-guest-card')+
  ' submit='+code('confirm')+' readiness='+(calls.readiness?.length??0)+' probe='+(calls.probe?.length??0)+' '+Object.values(count).join('/')
}

export async function routeUI({fixture,board,root,source,now,before}){
 const files=['query-only.mjs','preview-only.mjs','本机酒店配置服务_待审核_20261216.mjs',
  '原软件实际发卡运行组合_待审核_20261218.mjs','候选只读副本/web/software-connection.js','候选只读副本/web/product-login.js']
 const parts=files.map(file=>read('../local/local-only-R538/'+file))
 const digest=createHash('sha256').update(parts.join('')).digest('hex')
 assert.equal(digest==='3bef27973785922de6faf4518105a55966601dd5763ac955d566468b0593ee1a',before,'wrong before/after files')
 assert.equal(source,parts[4])
 // Separately check the configured room's original veto, including shutdown.
 for(const [binding,prepare,disabled] of [[true,false,true],[true,true,false],[false,false,true]]){
  const host=originalHold(binding,prepare)
  try{
   assert.equal(host.previewBlock('prepare',176)!==undefined,disabled)
   assert.ok(host.previewBlock('prepare',177))
   assert.ok(host.previewBlock())
   if(!before)assert.equal(host.runtimeReadiness().evidencePreviewDisabled,disabled)
  }finally{host.close()}
  assert.ok(host.previewBlock('prepare',176))
  if(!before)assert.equal(host.runtimeReadiness().evidencePreviewDisabled,true)
 }
 const js=source+'\n;\n'+parts[5]
 const html=read('./route-ui.html').replace('__CASES__',JSON.stringify(cases)).replace('__NOW__',String(now))
 const allowed=new Set([board+'rooms',board+'transition',path,...['evidence-preview','evidence-confirm',
  'read-guest-card','confirm'].map(k=>root+k)])
 const prefix='/'+randomUUID()+'/'
 let origin,current,opened=false,passed=0
 const bridge=createServer(async(req,res)=>{
  const send=(type,data)=>{
   res.setHeader('Content-Type',type+'; charset=utf-8')
   res.setHeader('Cache-Control','no-store')
   res.setHeader('Referrer-Policy','no-referrer')
   res.end(data)
  }
  try{
   assert.equal(req.headers.host,new URL(origin).host)
   if(req.method==='GET'&&req.url===prefix&&!opened){opened=true;return send('text/html',html)}
   assert.ok(opened)
   if(req.method==='GET'&&req.url===prefix+'client.js')return send('text/javascript',js)
   assert.equal(req.method,'POST');assert.equal(req.url,prefix+'action')
   assert.equal(req.headers.origin,origin);assert.equal(req.headers['content-type'],'application/json')
   let raw=''
   for await(const chunk of req){raw+=chunk;assert.ok(raw.length<=4096)}
   const msg=JSON.parse(raw),step=current
   assert.ok(step&&!step.busy&&msg.tag===step.tag)
   step.busy=true
   try{
    if(msg.end){
     const summary=step.check(msg.result)
     console.log('PASS',summary);passed++;current=null
     step.done.resolve()
     // Start the next case before the browser loads the next controller.
     if(passed<cases.length)await step.next.promise
     return send('application/json',JSON.stringify({summary}))
    }
    send('application/json',JSON.stringify(await step.handle(msg)))
   }catch(error){step.done.reject(error);throw error}finally{step.busy=false}
  }catch{res.writeHead(400);res.end()}
 })
 await new Promise((ok,fail)=>{bridge.once('error',fail);bridge.listen(0,'127.0.0.1',ok)})
 origin='http://127.0.0.1:'+bridge.address().port
 let pending
 try{
  for(const [entry,mode] of cases){
   const hold=mode==='default'?originalHold():null
   const tag=entry+'/'+mode
   try{
    await fixture({entry,previewBlock:hold?.previewBlock,noReadiness:mode==='server-veto'},async({handler,count,config})=>{
     const calls={},products=new Map()
     let limited=false,restored=false
     let route=mode==='query'?'query':['default','outer'].includes(mode)?'preview':'business'
     const snapshot=()=>{
      if(hold)return {ready:true,bindingOnly:true,...hold.runtimeReadiness()}
      if(mode==='missing'||limited&&mode==='late-unknown')return {ready:true,bindingOnly:false}
      if(mode==='conflict')return {...business,bindingOnly:true}
      if(mode==='no-card')return {...business,cardExecutionEnabled:false}
      return business
     }
     const endpoint=async()=>{
      if(!products.has(route)){
       const businessHandler=route==='query'?queryOnly(53,handler):route==='preview'?previewOnly(53,handler):handler
       const app=createOriginalProductServer({port:0,businessHandler,businessReadiness:snapshot,
        catalog:async()=>{throw Error('catalog is outside this fixture')}})
       const address=await app.listen()
       products.set(route,{app,base:'http://127.0.0.1:'+address.port})
      }
      return products.get(route).base
     }
     const done=Promise.withResolvers(),next=Promise.withResolvers()
     const timer=setTimeout(()=>done.reject(Error('timeout '+tag)),120000)
     const check=result=>verify({before,entry,mode,calls,result,count})
     async function handle(msg){
      if(msg.restrict){
       assert.ok(mode.startsWith('late-')||mode.startsWith('consent-')||mode==='save-veto')
       limited=true
       if(mode.endsWith('-query')||mode==='save-veto')route='query'
       if(mode.endsWith('-preview'))route='preview'
       return {}
      }
      if(msg.restore){route='business';limited=false;restored=true;return {}}
      assert.ok(allowed.has(msg.path))
      const key=msg.path.split('/').at(-1)
      if(key==='readiness'&&limited&&mode==='late-error'){
       (calls[key]??=[]).push('offline')
       return {offline:true}
      }
      if(mode==='lost-proof'&&key==='evidence-confirm')config.flags={writeScopeGate:false}
      const base=await endpoint()
      const res=await fetch(base+msg.path,{method:msg.body===undefined?'GET':'POST',body:JSON.stringify(msg.body),
       headers:{origin:base,authorization:'Bearer synthetic_only_fixture','content-type':'application/json'},
       redirect:'error',signal:AbortSignal.timeout(3500)})
      const body=await res.json()
      const counter=key==='readiness'&&restored?'probe':key
      ;(calls[counter]??=[]).push(res.status)
      if(key==='rooms'&&(entry==='room'||calls.rooms.length===2)){
       if(mode==='after-board')route='preview'
       if(mode==='query-after-board')route='query'
      }
      if(key==='evidence-preview'&&res.status===200)assert.equal(body.executionEnabled,mode!=='server-veto')
      if(key==='evidence-confirm'&&mode==='read-veto'||key==='read-guest-card'&&mode==='write-veto')route='query'
      return {status:res.status,body}
     }
     current={tag,handle,check,done,next,busy:false}
     if(!passed)console.log('Open once within 120s: '+origin+prefix)
     pending?.resolve();pending=next
     try{await done.promise}catch(e){console.error('FAIL',tag,e.message,calls,count);throw e}
     finally{
      clearTimeout(timer)
      for(const {app} of products.values()){app.server.closeAllConnections();await app.close()}
     }
    })
   }finally{hold?.close()}
  }
  assert.equal(passed,cases.length)
  console.log(passed,'route UI comparisons passed.',before?'Before':'After','No production connection.')
 }finally{bridge.close();bridge.closeIdleConnections()}
}
