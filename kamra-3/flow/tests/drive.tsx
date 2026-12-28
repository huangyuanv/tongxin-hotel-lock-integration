// Test code only. No server. Either compare actual fetch arguments to a deterministic
// transcript or pass a restricted message to the offline Python fixture in the test host.
import {walkthrough} from './demo'
import {createRoot} from 'react-dom/client'
import Detail from 'test-detail'
import Rooms from 'test-rooms'
import {setCurrentProperty} from 'test-api'
const suite=window.__fixtures
const mount=document.getElementById('app')!
const zh=__LANG__==='zh-CN'
const results=[]
let row=null, root=null, calls=[], phase='', captured=[], counter=0, inflight=0
const pending=new Map()
window.__unexpected=[]
window.csrf_token='SYNTHETIC-TEST'
const clean=s=>String(s??'').replace(/\s+/g,' ').trim()
const ok=(x,label)=>{if(!x)throw Error(label)}
const pause=(ms=8)=>new Promise(r=>setTimeout(r,ms))
const noop=()=>{}
const visible=()=>clean(mount.innerText)
function fail(e){
  if(window.__pageCheck?.result==='FAIL')return
  const msg=String(e?.message||e)
  const p=document.createElement('p')
  p.textContent='FAIL '+(row?.label||'')+' '+phase+' '+msg
  p.style.cssText='position:fixed;z-index:99999;top:6px;left:6px;background:#862b2b;color:white;padding:6px 12px'
  document.body.prepend(p)
  window.__pageCheck={result:'FAIL',case:row?.label,phase,error:msg,calls,ui:visible().slice(-520)}
}
window.addEventListener('error',e=>fail(e.error||e.message))
window.addEventListener('unhandledrejection',e=>fail(e.reason))
const button=(re,r=mount)=>[...r.querySelectorAll('button')].find(b=>re.test(clean(b.innerText)))
async function until(label,fn){
  phase=label
  for(let i=0;i<280;i++){
    const found=fn()
    if(found)return found
    await pause()
  }
  throw Error('Missing '+label)
}
const panel=()=>mount.querySelector('[data-tx-drill]')
const cmd=(action)=>panel()?.querySelector('[data-tx-action="'+action+'"]')
const state=()=>panel()?.getAttribute('data-tx-drill')
const view=()=>mount.querySelector('[role=dialog]')
function compare(x,y){
  const sorted=o=>JSON.stringify(Object.entries(o).sort(([a],[b])=>a.localeCompare(b)))
  return sorted(x)===sorted(y)
}
if(suite.live){
  window.chrome.webview.addEventListener('message',e=>{
    const receiver=pending.get(e.data.id)
    if(!receiver){fail(Error('Unexpected fixture response'));return}
    pending.delete(e.data.id)
    receiver(e.data.reply)
  })
}
const single=new Set(['kamra.api.check_in','kamra.tongxin_review.act','kamra.checkin.issue_keys'])
window.fetch=async(path,opts)=>{
  let response
  try{
    ok(row&&typeof path==='string'&&path.startsWith('/api/method/'),'Non-fixture request')
    const method=path.slice('/api/method/'.length)
    ok(opts?.method==='POST'&&opts.credentials==='include','Unexpected method')
    ok(opts.headers?.['X-Frappe-CSRF-Token']==='SYNTHETIC-TEST','No synthetic CSRF header')
    if(__FLOW__&&single.has(method))ok(opts.redirect==='error','Redirect might resend a POST')
    const body=JSON.parse(opts.body)
    const index=calls.length
    calls.push([method,body.action??null])
    if(suite.live){
      const id=++counter
      response=await new Promise(resolve=>{
        pending.set(id,resolve)
        window.chrome.webview.postMessage({id,label:row.label,method,body})
      })
    }else{
      const expected=row.trace[index]
      ok(expected?.method===method&&compare(body,expected.body),'Different body or request order at '+index)
      response=expected.reply
    }
    ok(response&&!response.invalid,'Fixture rejected request '+index)
  }catch(e){fail(e);throw e}
  if(row.busy_escape&&path==='/api/method/kamra.api.check_in'){
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
    await pause(30)
    if(!view()||calls.at(-1)[0]!=='kamra.api.check_in')fail(Error('Closed wizard before arrival returned'))
  }
  if(response.lost)throw new TypeError('Synthetic lost response')
  if(response.late){
    inflight++
    await pause(340)
    inflight--
  }
  return new Response(JSON.stringify(response.csrf?{exc_type:'CSRFTokenError'}:{message:response.message}),
    {status:response.status??200,headers:{'Content-Type':'application/json'}})
}
async function open(entry,occupied=false){
  if(root)root.unmount()
  root=createRoot(mount,{onUncaughtError:fail,onRecoverableError:fail})
  if(entry==='detail')root.render(<Detail row={{name:'SYN-R'}} onClose={noop} reload={noop}/>)
  else{
    root.render(<Rooms/>)
    const tile=await until('room tile',()=>mount.querySelector(zh?'button[aria-label="101 号客房"]':'button[aria-label="Room 101"]'))
    tile.click()
  }
  if(entry==='room')await until('stay opened',()=>visible().includes('SYNTHETIC'))
  if(occupied){
    await until('hold on reopen',()=>panel()||/not verified|暂勿|待核|未核/.test(visible()))
    await pause()
    ok(!button(zh?/^入住 101$/:/^Check in to (room )?101/),'Unsafe second arrival')
  }
}
async function take(action,want){
  const b=await until('button '+action,()=>cmd(action))
  const start=calls.length
  const check=panel().querySelector('input[type=checkbox]')
  if(['reserve','submit'].includes(action)){
    ok(check&&!check.checked&&b.disabled,'Consent should be explicit')
    b.click()
    ok(start===calls.length,'Unconfirmed action')
    check.click()
    await until('confirmed',()=>!b.disabled)
  }else ok(!check&&!b.disabled,'Unexpected consent or disabled action')
  b.click()
  b.click()
  await until('request '+action,()=>calls.length>start)
  if(want==='unmounted'){
    await until('delayed response',()=>inflight===1)
    return
  }
  await until('outcome '+want,()=>state()===want&&panel()?.getAttribute('aria-busy')==='false')
  ok(calls.length===start+1,'Duplicate action '+action)
  if(want==='uncertain')ok(cmd('inspect')&&!cmd('submit'),'Uncertain action exposed a retry')
  if(want==='pending')ok(cmd('lookup')&&!cmd('submit'),'Pending must query only')
  if(['not_sent','closed','blocked','sample_match'].includes(want))
    ok(!panel().querySelector('[data-tx-action]'),'Terminal action offered')
  if(want==='sample_match')ok(/No physical card|未发放或核实实体卡/.test(visible()),'Missing synthetic boundary')
  if(suite.focus===want)await focus()
}
async function focus(){
  await pause(320)
  for(const a of document.getAnimations())if(Number.isFinite(a.effect.getComputedTiming().endTime))a.finish()
  panel()?.scrollIntoView({block:'center',behavior:'instant'})
  await pause(70)
  const marks=panel()?.querySelectorAll('button,p,time,label')??[]
  const clipped=[...marks].filter(b=>{
    const r=b.getBoundingClientRect()
    return r.left< -1||r.right>innerWidth+1||(b.clientWidth&&b.scrollWidth>b.clientWidth+2)
  })
  ok(!clipped.length,'Clipped drill panel')
}
async function test(r){
  row=r;calls=[];captured=[]
  window.localStorage.clear()
  setCurrentProperty('SYN-P')
  let entry=r.entry
  await open(entry)
  const checkin=await until('enter',()=>button(zh?/^入住$/:/^Check in$/))
  checkin.click()
  const confirmLabel=zh?/^入住 101(，稍后完成)?$/:/^Check in to (room )?101(, finish later)?$/
  const confirm=await until('confirm check-in',()=>view()&&button(confirmLabel,view()))
  confirm.click()
  const lost=['save_lost','save_no_reply','no_ack_reopen','save_close'].includes(r.case)
  await until('arrival result',()=>lost?/Check-in result unknown|入住结果待核/.test(visible()):
    /SYNTHETIC is checked in to room 101|SYNTHETIC 已入住 101/.test(visible()))
  await pause(16)
  if(lost)ok(!button(confirmLabel,view()),'Repeated check-in available')
  if(r.case!=='manual')ok(!/handed over|已交接/.test(visible()),'False handover')
  else ok(/handed over|已交接/.test(visible()),'Manual path lost')
  if(r.prior||lost||['disabled','manual'].includes(r.case))ok(!panel(),'Unexpected panel')
  else ok(state()==='idle','Missing opt-in')
  for(const [action,want] of r.steps){
    if(action==='close'){
      const back=await until('return',()=>button(zh?/^返回住单$/:/^Return to stay$/,view()))
      const n=calls.length
      if(r.escape)document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
      else back.click()
      if(want==='idle')await until('refreshed record',()=>state()==='idle')
      else await until('original booking',()=>button(zh?/^入住$/:/^Check in$/)&&calls.length>n)
      await pause(22)
      ok(calls.length-n===(entry==='room'?2:1),'Unexpected post-close activity')
    }else if(action==='reopen'){
      const back=button(zh?/^入住$/:/^Check in$/)
      ok(back,'Expected existing reservation')
      back.click()
      await until('outstanding check-in warning',()=>/Check-in result unknown|入住结果待核/.test(visible()))
      ok(!button(confirmLabel,view()),'Reopen offered unresolved arrival')
    }else if(action==='other'){
      const n=calls.length
      entry=entry==='room'?'detail':'room'
      await open(entry,true)
      ok(calls.length-n===(entry==='room'?2:1),'Side effect on open')
      if(want==='idle')ok(state()==='idle','No fresh inspection on reopen')
      else ok(!panel(),'Inactive permission still offers drill')
    }else await take(action,want)
    captured.push([action,want])
    ok(!/handed over|已交接/.test(visible()),'False handover after '+action)
    if(suite.focus===want)break
  }
  if(r.case==='late_response'){
    await until('late completion',()=>inflight===0)
    await pause(20)
    ok(state()==='sample_match','Stale completion overwrote state')
  }
  ok(!pending.size&&!window.__unexpected.length,'Unexpected work')
  ok(!calls.filter(c=>c[1]==='submit').slice(1).length,'Extra submit')
  if(!suite.live&&!suite.focus)ok(calls.length===r.trace.length,'Incomplete recording')
  results.push({name:r.label,calls,steps:captured,state:state()??'hidden'})
}
async function run(){
  for(const r of suite.rows)await test(r)
  await pause(65)
  if(window.__pageCheck?.result==='FAIL')return
  const p=document.createElement('p')
  p.textContent='PASS · '+results.length+' / '+suite.rows.length
  if(!suite.focus){
    p.style.cssText='position:fixed;z-index:99999;top:6px;left:6px;background:#114c3c;color:white;padding:6px 12px;border-radius:6px;font:14px system-ui'
    document.body.prepend(p)
  }
  window.__pageCheck={result:'PASS',locale:__LANG__,cases:results,viewport:[innerWidth,innerHeight]}
}
if(suite.demo)walkthrough(suite,fail)
else run().catch(fail)
