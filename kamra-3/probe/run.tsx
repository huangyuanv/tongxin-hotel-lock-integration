import {ModulePage} from 'test-settings'
import Rooms from 'test-rooms'
// Offline replay. Never contact an API. Match each observed request to a captured server call.
import {createRoot} from 'react-dom/client'
import Detail from 'test-detail'
import fixture from 'test-fixture'
const patched = __GUARDED__
const mount = document.getElementById('app')!
const results = []
let phase='', cases=[], current = null
window.__unexpected = []
const clean=s=>(s??'').replace(/\s+/g,' ').trim()
function ok(x,why){if(!x) throw Error(why)}
function fail(err){
  if(window.__pageCheck?.result==='FAIL') return
  const failure=document.createElement('p')
  failure.textContent='FAIL '+(current?.name||'')+' '+phase+' '+String(err)
  document.body.prepend(failure)
  window.__pageCheck={result:'FAIL',case:current?.name,phase,error:String(err?.stack||err),ui:clean(mount.innerText).slice(-600),calls:cases}
}
window.addEventListener('error',e=>fail(e.error||e.message))
window.addEventListener('unhandledrejection',e=>fail(e.reason))
const pause=(ms=12)=>new Promise(r=>setTimeout(r,ms))
const find=(re,root:ParentNode=mount)=>[...root.querySelectorAll('button')].find(b=>re.test(clean(b.innerText)))
async function until(label,fn){
  phase=label
  for(let i=0;i<85;i++){
    const x=fn()
    if(x) return x
    await pause()
  }
  throw Error('Missing '+label)
}
async function click(re,root:ParentNode=mount){
  const b=await until(String(re),()=>find(re,root))
  ok(!b.disabled,'unexpected disabled button '+re)
  b.click()
}
const wizard=()=>mount.querySelector('[role="dialog"]')
const confirmLabel=/^Check in to (room )?101(, finish later)?$/
const text=()=>clean(wizard()?.innerText)
const noop=()=>{}
function newDetail(){
  const root=createRoot(mount,{onUncaughtError:fail,onRecoverableError:fail})
  root.render(<Detail row={{name:'SYN-R'}} onClose={noop} reload={noop}/>)
  return root
}
async function run(row){
  current=row;cases=[]
  let reopened=false
  window.__service=async (method,args)=>{
    const op=method.split('.').at(-1)
    cases.push(op)
    if(args?.reservation!=='SYN-R'||Object.keys(args).length!==1) {
      window.__unexpected.push('Unexpected arguments'); throw Error('Unexpected arguments')
    }
    if(method==='kamra.api.reservation_detail') return structuredClone(reopened?row.reopened:row.before)
    if(method==='kamra.checkin.checkin_flow') return structuredClone(reopened?row.reflow:row.flow)
    if(method==='kamra.api.check_in'){
      if(reopened && row.name==='backfill-confirm' && !patched) return structuredClone(row.extra)
      if(reopened){window.__unexpected.push('Replay');throw Error('Replay')}
      reopened=true
      if(row.name==='lost-reply') throw Error('Synthetic response lost')
      return structuredClone(row.result)
    }
    window.__unexpected.push(method)
    throw Error('Unexpected method')
  }
  const trace=['reservation_detail','checkin_flow','check_in']
  let root=newDetail()
  await click(/^Check in$/)
  await until('open wizard',wizard)
  if(row.name.startsWith('backfill')) await click(/^Skip to check-in$/,wizard())
  await until('check-in confirmation',()=>find(confirmLabel,wizard()))
  const keyStep=[...wizard().querySelectorAll('ul li')].find(e=>e.textContent.includes('Keys'))
  const green=!!keyStep?.querySelector('.bg-emerald-500')
  ok(![...wizard().querySelectorAll('nav button')].some(b=>b.textContent.includes('Keys')), 'Keys stepper visible')
  const beforeSubmit=text()
  await click(confirmLabel,wizard())
  const lost=row.name==='lost-reply'
  if(lost) {
    trace.push('checkin_flow')
    await until('lost reply hold',()=>text().includes('Synthetic response lost')||text().includes('Check-in result unknown'))
  } else await until('finished',()=>text().includes('SYNTHETIC is checked in to room 101'))
  await pause(32)
  const summary=text(), handed=/key\(s\) handed over/.test(summary)
  const tellsEncode=/Make the keys at the encoder/.test(summary)
  const retryEnabled=!!find(confirmLabel,wizard())&&!find(confirmLabel,wizard()).disabled
  const guarded=patched&&row.kind!=='manual'
  ok(handed=== (!!row.count&&!lost&&!guarded),'handed-over message mismatch')
  ok(tellsEncode===(row.kind==='timeout'&&!guarded),'encoder advice mismatch')
  ok(retryEnabled===(lost&&!guarded),'retry state mismatch')
  ok(green=== (!!row.count&&!guarded),'pre-confirmation status')
  if (guarded) ok(/not verified|result unknown|pending verification/i.test(summary),'expected a clear hold')
  ok(cases.join()===trace.join(),'initial call order')
  root.unmount()
  const reopenStart=cases.length
  root=newDetail()
  await until('reopened checked-in stay',()=>mount.innerText.includes('Checked In'))
  await pause(42)
  const reopenTrace=cases.slice(reopenStart)
  ok(reopenTrace.join()==='reservation_detail','reopen must be read only')
  ok(!find(/^Check in$/),'check-in action unexpectedly re-enabled')
  const detail=clean(mount.innerText)
  if(fixture.aligned) ok(detail.includes('Tongxin key issuance not verified')===guarded,'hold on re-open')
  const backfill=row.name.startsWith('backfill')
  ok(!!find(/^Finish check-in \(1\)$/)===backfill,'expected backfill availability')
  trace.push('reservation_detail')
  let reentry='',second=''
  if(backfill){
    await click(/^Finish check-in \(1\)$/)
    await until('backfill wizard',()=>find(/^Skip to check-in$/))
    await click(/^Skip to check-in$/,wizard())
    await until('backfill review',()=>find(confirmLabel,wizard())||find(/^Return to stay$/,wizard()))
    await pause(32)
    trace.push('checkin_flow')
    reentry=text()
    ok(cases.join()===trace.join(),'opening backfill should be read-only')
    if(row.name==='backfill-confirm'){
      if(guarded){
        ok(!find(confirmLabel,wizard())||find(confirmLabel,wizard()).disabled,'duplicate action remains')
        await click(/^Return to stay$/,wizard())
        await until('back to stay',()=>!wizard())
        trace.push('reservation_detail')
      } else {
        await click(confirmLabel,wizard())
        await until('deliberate second confirmation',()=>text().includes('SYNTHETIC is checked in'))
        trace.push('check_in')
      }
      second=text()
    }
  }
  await pause(16)
  ok(cases.join()===trace.join() && !window.__unexpected.length,'unexpected extra request')
  results.push({name:row.name,green,handed,tellsEncode,retryEnabled,requests:cases.slice(),reopenTrace,summary,beforeSubmit,detail,reentry,second})
  root.unmount()
}
async function capture(name) {
  const row = fixture.cases.find(v=>v.name===name)
  current=row
  const zh=__LANG__==='zh-CN'
  let after=false
  window.__service=async(method,args)=>{
    ok(args.reservation==='SYN-R' && Object.keys(args).length===1,'expected only the synthetic stay')
    cases.push(method.split('.').at(-1))
    switch(method){
      case 'kamra.api.reservation_detail':return structuredClone(after?row.reopened:row.before)
      case 'kamra.checkin.checkin_flow':return structuredClone(after?row.reflow:row.flow)
      case 'kamra.api.check_in':
        ok(!after,'repeat request')
        after=true
        if(name==='lost-reply') throw Error(zh?'合成回执丢失':'Synthetic response lost')
        return structuredClone(row.result)
    }
    throw Error('Unexpected '+method)
  }
  newDetail()
  await click(zh?/^入住$/:/^Check in$/)
  await until('open wizard',wizard)
  await click(zh?/^入住 101$/:confirmLabel,wizard())
  const lost=name==='lost-reply'
  const signal=zh ? (lost?'入住结果待核':'SYNTHETIC 已入住 101') : (lost?'Check-in result unknown':'SYNTHETIC is checked in to room 101')
  await until('visible outcome',()=>text().includes(signal))
  await pause(340)
  for(const a of document.getAnimations()) if (Number.isFinite(a.effect.getComputedTiming().endTime)) a.finish()
  await pause(100)
  const output=text()
  const handed=/已交接|handed over/.test(output)
  ok(handed===(!patched&&!lost),'unexpected key handover state')
  if(patched) ok(/暂勿|Do not/.test(output)&&!/去编码|at the encoder/.test(output),'hold missing')
  ok(cases.join()==='reservation_detail,checkin_flow,check_in'+(lost?',checkin_flow':''),'wrong number of requests')
  const visible=[...wizard().querySelectorAll('h2,button,p,a')].filter(b=>clean(b.innerText))
  const clipped=visible.filter(b=>{const box=b.getBoundingClientRect();return box.left< -1 || box.right>innerWidth+1 || box.top< -1 || box.bottom>innerHeight+1 || (b.clientWidth && b.scrollWidth>b.clientWidth+2)})
  ok(!clipped.length,'clipped controls or text: '+JSON.stringify([innerWidth,innerHeight,clipped.map(x=>[x.innerText,x.getBoundingClientRect().toJSON()])]))
  window.__pageCheck={result:'PASS',mode:patched?'guarded':'baseline',version:fixture.version,cases:[{name,handed,summary:output,requests:cases}],viewport:[innerWidth,innerHeight],clipped:clipped.length}
}
async function boardCase(row) {
  current=row;cases=[]
  let checkedIn=false
  async function fake(method,args){
    const op=method.split('.').at(-1)
    cases.push(op)
    const data=checkedIn?row.post:row.pre
    ok(Object.keys(args).length===1,'extra arguments')
    switch(method){
      case 'kamra.rooms.rooms_board':
        ok(args.property==='SYN-P','board property')
        return structuredClone(data.board)
      case 'kamra.rooms.room_detail':
        ok(args.room==='SYN-ROOM','same room')
        return structuredClone(data.room)
      case 'kamra.checkin.checkin_flow':
        ok(args.reservation==='SYN-R','flow stay')
        return structuredClone(checkedIn?row.reflow:row.flow)
      case 'kamra.api.check_in':
        ok(!checkedIn && args.reservation==='SYN-R','repeated stay')
        checkedIn=true
        if(row.name==='lost-reply') throw Error('Synthetic response lost')
        return structuredClone(row.result)
      case 'kamra.api.reservation_detail':
        ok(checkedIn && args.reservation==='SYN-R','same stay on reopen')
        return structuredClone(row.reopened)
    }
    window.__unexpected.push(method); throw Error('unexpected '+method)
  }
  window.__service=fake
  const open=async()=>{
    const root=createRoot(mount,{onUncaughtError:fail,onRecoverableError:fail})
    root.render(<Rooms/>)
    const tile=await until('101 board tile',()=>mount.querySelector('button[aria-label="Room 101"]'))
    tile.click()
    return root
  }
  let root=await open()
  await until('room arrival',()=>text().includes('SYNTHETIC')&&find(/^Check in$/))
  await click(/^Check in$/)
  await until('review check-in',()=>wizard()&&find(confirmLabel,wizard()))
  await click(confirmLabel,wizard())
  const lost=row.name==='lost-reply'
  await until('room result',()=>lost? /Synthetic response lost|Check-in result unknown/.test(text()):text().includes('SYNTHETIC is checked in to room 101'))
  await pause(32)
  const summary=text()
  const handed=/key\(s\) handed over/.test(summary)
  const hold=patched&&row.kind!=='manual'
  ok(handed=== (!!row.count&&!lost&&!hold),'room handover')
  if(hold) ok(/not verified|result unknown/.test(summary),'room hold')
  if(lost&&hold) ok(!find(confirmLabel,wizard()),'lost outcome can submit')
  const trace=['rooms_board','room_detail','checkin_flow','check_in']
  if(lost)trace.push('checkin_flow')
  ok(cases.join()===trace.join(),'room check-in request order')
  root.unmount()
  root=await open()
  await until('room in house',()=>text().includes('SYNTHETIC')&&text().includes('In the room now')&&find(/^Check out$/))
  await pause(42)
  const detail=text()
  ok(!find(/^Check in$/),'check-in re-enabled in room drawer')
  ok(detail.includes('Tongxin key issuance not verified')===hold,'hold on room reopen')
  root.unmount()
  root=newDetail()
  await until('original reservation',()=>mount.innerText.includes('Checked In'))
  await pause(32)
  ok(!find(/^Check in$/),'check-in re-enabled on reservation')
  ok(mount.innerText.includes('Tongxin key issuance not verified')===hold,'hold on stay reopen')
  const reopenTrace=cases.slice(trace.length)
  ok(reopenTrace.join()==='rooms_board,room_detail,reservation_detail'&&!window.__unexpected.length,'new operation on re-open')
  ok(cases.filter(x=>x==='check_in').length===1,'more than one check-in')
  results.push({name:row.name,requests:cases.slice(),handed,summary,detail,reopenTrace})
  root.unmount()
}
async function settingsCase(readOnly,withdrawn){
  const {spec,editors,page}=fixture.result
  cases=[]
  current={name:readOnly?'readonly':withdrawn?'lost-hook':patched?'save-review':'manual-only'}
  const section={id:'door_locks',title:'Door locks',description:'',settings:[spec]}
  const module={id:page,title:'Front Desk',sections:[section],related:[],editors,values:{door_lock_adapter:'manual'},can_edit:!readOnly}
  let saved=null
  window.__service=async(method,args)=>{
    cases.push(method)
    ok(method==='kamra.settings.save_settings' && args.module==='front-desk' && args.property==='SYN-P','settings route')
    ok(JSON.stringify(args.changes)==='{"door_lock_adapter":"tongxin"}','only adapter key')
    if(withdrawn) throw Error('Door lock system: pick one of manual.')
    ok(fixture.result.save==='ok'&&fixture.result.writes===1,'unexpected server state')
    return {ok:true,values:{door_lock_adapter:fixture.result.selectedAfter}}
  }
  const root=createRoot(mount,{onUncaughtError:fail,onRecoverableError:fail})
  root.render(<ModulePage module={module} sources={{countries:[],timezones:[]}} onDirtyChange={noop} onSaved={x=>{saved=x}}/>)
  const select=await until('door lock select',()=>mount.querySelector('#setting-door_lock_adapter'))
  await pause(40)
  const options=[...select.options].map(x=>x.value)
  ok(options.join()===(patched?'manual,tongxin':'manual'),'settings options')
  ok(select.disabled===readOnly,'role state')
  ok(mount.innerText.includes('offline review only')===patched,'review-only disclosure')
  if(!readOnly&&patched){
    select.value='tongxin'
    select.dispatchEvent(new Event('change',{bubbles:true}))
    await click(/^Save changes$/)
    await until('save result',()=>mount.innerText.includes(withdrawn?'pick one of manual':'Saved'))
    ok((withdrawn?saved===null:saved?.door_lock_adapter==='tongxin')&&cases.length===1,'saving selection')
  } else ok(!cases.length&&saved===null,'unexpected settings change')
  results.push({name:current.name,options,readOnly,saved,requests:cases.slice(),summary:clean(mount.innerText)})
  root.unmount()
}
async function main(){
  if(fixture.settings){
    await settingsCase(false,false);await settingsCase(true,false)
    if(patched)await settingsCase(false,true)
  }
  if(__SHOT__) return capture(__SHOT__)
  for(const row of fixture.cases) await (fixture.board ? boardCase(row) : run(row))
  mount.style.cssText='font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif;color:#152e43;padding:28px 4vw;max-width:1100px;margin:auto;overflow-wrap:anywhere'
  const table=(tag:string,s:string,css:string,parent=mount)=>{
    const item=document.createElement(tag)
    item.style.cssText=css
    item.textContent=s
    parent.append(item)
    return item
  }
  const label=fixture.settings?'门锁设置':fixture.board?'房态入住与重开':'住单入住与重开'
  const version=patched?(fixture.aligned||fixture.board||fixture.settings?'配套保护':'新前端回放原响应'):'原版行为对照'
  ok(!window.__unexpected.length,'unexpected service request')
  if(window.__pageCheck?.result==='FAIL') return
  table('p','KAMRA  v2.8.15     /     合成数据     /     '+version,'color:#526c80;letter-spacing:.06em;font-weight:600')
  table('h1',label,'font-size:28px;font-weight:650;margin:7px 0')
  table('p','PASS  ·  '+results.length+' 组符合本页预期','color:#08794c;font-size:18px;font-weight:650')
  table('p','仅核对合成场景。原版会复现已知问题，测试通过不代表实体发卡成功。','margin:3px 0 20px;color:#475d6c')
  for(const row of results){
    const item=table('div','','border-top:1px solid #d4dfe4;padding:9px 0;display:flex;gap:8px 20px;flex-wrap:wrap;align-items:center')
    table('b',row.name,'width:152px',item)
    const status=fixture.settings?(row.saved?'已保存测试配置':row.readOnly?'只读':'未保存'):row.handed?(row.name==='manual'?'手工对照':'原版显示已交'):'未显示已交'
    table('span',status,'width:150px;color:'+(row.handed&&row.name!=='manual'?'#ad4700':'#116658'),item)
    table('span',fixture.settings?'选项 '+row.options.join(', ')+'   ·   保存请求 '+row.requests.length:'入住请求 '+row.requests.filter(v=>v==='check_in').length+'   ·   仅重开 '+row.reopenTrace.join(' → '),'color:#4d6471;flex:1;min-width:245px',item)
    const details=table('details','','max-width:100%',item)
    table('summary','查看文字','cursor:pointer',details)
    table('div',row.summary,'font-size:13px;color:#43586b;padding:9px 0',details)
  }
  window.__pageCheck={result:'PASS',mode:patched?'guarded':'baseline',version:fixture.version,cases:results}
}
main().catch(fail)
