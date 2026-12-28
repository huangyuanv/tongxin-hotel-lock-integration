// Optional walk-through for review without a site. The real components use recorded, synthetic
// replies through the same API client. Navigation and concessions for the demo stay in this file.
import {createRoot} from 'react-dom/client'
import Rooms from 'test-rooms'
import Detail from 'test-detail'
import {setCurrentProperty} from 'test-api'

const style = `
  html,body{height:100%;margin:0}
  #app{height:100%;display:flex;flex-direction:column;overflow:hidden;background:#f4f6f5}
  .demo-header{flex-shrink:0;padding:14px 22px 12px;color:#f7fffd;background:#103e35;font:14px/1.45 system-ui,"Microsoft YaHei",sans-serif}
  .demo-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
  .demo-title{font-size:17px;font-weight:700;margin-right:8px}
  .demo-header select,.demo-header button{color:#153c33;border-radius:6px;padding:6px 10px;font-size:14px;background:white;cursor:pointer}
  .demo-header button{color:#e6fff6;border:1px solid #95bcb2;background:#194b40}
  .demo-header select{appearance:none;padding-right:28px}
  .demo-picker{position:relative;display:inline-flex}
  .demo-picker::after{content:"";width:7px;height:7px;border-right:2px solid #16483c;border-bottom:2px solid #16483c;transform:rotate(45deg);position:absolute;right:10px;top:calc(50% - 5px);pointer-events:none}
  .demo-header select option{background:white;color:#103e35}
  .demo-header :focus-visible{outline:3px solid #ffe7a4;outline-offset:3px}
  .demo-note{color:#d6eee8;font-size:13px;margin-inline-start:auto}
  .demo-guide{display:flex;gap:16px;align-items:center;justify-content:space-between;margin-top:10px}
  .demo-guide strong{color:#ffe2a2}
  .demo-guide small{font-size:13px;white-space:nowrap;font-variant-numeric:tabular-nums}
  #demo-main{position:relative;isolation:isolate;overflow:auto;transform:translateZ(0);flex:1;min-height:0;padding:20px}
  #demo-main:has([role="dialog"]){overflow:hidden}
  #demo-main [data-demo-next]{scroll-margin-block:22px;outline:3px solid #c88418;outline-offset:3px}
  #demo-main [data-demo-next]:focus-visible{outline-color:#0e745d}
  #demo-main [data-demo-next]:disabled{outline:0}
  @media(max-width:730px){
    .demo-header{padding:10px 12px;font-size:13px}
    .demo-row{gap:6px}
    .demo-title{width:100%;font-size:15px}
    .demo-header select{padding-right:24px}
    .demo-note{order:5;margin:0;width:100%;font-size:12px}
    .demo-header select,.demo-header button{font-size:13px;padding:5px 6px}
    .demo-guide{display:block;margin-top:6px}
    .demo-guide small{display:block;margin-top:4px}
    #demo-main{padding:10px}
  }
`
const names={match:'写入与读回相符',timeout_then_written:'丢回执后查回结果',accepted:'只收到业务受理',
  wrong_end:'读回的结束时间不符',no_scope:'缺整卡授权',save_lost:'入住保存后丢回执'}
const labels={inspect:'核对原记录',preview:'预览首发',reserve:'确认并模拟预约',read:'模拟读卡',
  submit:'模拟提交一次',lookup:'查原请求',readback:'核对模拟读回'}
const clean=s=>String(s??'').replace(/\s+/g,' ').trim()
const hold='本页只回放 101 合成住单的指定步骤。'
export function walkthrough(suite,fail){
  const css=document.createElement('style')
  css.textContent=style
  document.head.appendChild(css)
  const mount=document.getElementById('app')
  mount.innerHTML=`<header class="demo-header"><div class="demo-row">
    <div class="demo-title">同欣 101 · 前台演练</div>
    <span class="demo-picker"><select id="demo-case" aria-label="演练情形"></select></span>
    <span class="demo-picker"><select id="demo-entry" aria-label="切换入口"><option value="detail">住单详情</option><option value="room">房态</option></select></span>
    <button id="demo-reset" type="button">重置样例</button>
    <span class="demo-note">合成回放 · 不连接酒店或发卡器</span>
    </div><div class="demo-guide" aria-live="polite"><strong id="demo-next"></strong>
    <small id="demo-counts"></small></div></header><main id="demo-main"></main>`
  const get=id=>document.getElementById('demo-'+id)
  const pick=get('case'),entry=get('entry'),area=get('main')
  Object.entries(names).forEach(([id,text])=>pick.add(new Option(text,id)))
  let root,record,saved,submits,lookups,returns,seen,active,stopped
  let current,waitForClose=false
  const ok=(x,msg)=>{if(!x)throw Error(msg)}
  function update(){
    get('counts').textContent='模拟提交 '+submits+' · 查原号 '+lookups+' · 读回 '+returns+' · 实体操作 0'
  }
  const find=re=>[...area.querySelectorAll('button')].find(b=>re.test(clean(b.innerText)))
  const target=b=>{
    if(b===active&&b?.isConnected)return
    area.querySelectorAll('[data-demo-next]').forEach(node=>node.removeAttribute('data-demo-next'))
    if(b){
      b.setAttribute('data-demo-next','')
      requestAnimationFrame(()=>{if(b.isConnected&&b===active){
        b.scrollIntoView({block:'nearest',inline:'nearest'})
        if(area.querySelector('[role="dialog"]'))area.scrollTop=0
      }})
    }
    active=b
  }
  function show(){
    if(area.querySelector('[role="dialog"]'))area.scrollTop=0
    const panel=area.querySelector('[data-tx-drill]')
    const prompt=get('next')
    const tell=(text,b=null)=>{prompt.textContent=text;target(b)}
    const back=find(/^返回住单$/)
    if(stopped)return tell('已停止。请核对合成数据，或重置样例。')
    if(waitForClose&&back)return tell('入住回执丢失。点“返回住单”核对原记录，勿重新入住。',back)
    if(panel){
      const cmd=panel.querySelector('[data-tx-action]')
      const box=panel.querySelector('input[type=checkbox]')
      if(box&&!box.checked)return tell('请核对 101 及起止，勾选本人确认。',box)
      const now=panel.getAttribute('data-tx-drill')
      if(now==='sample_match')return tell('合成核对完成。可切换入口查看同一记录，或重置样例。')
      if(now==='blocked')return tell(pick.value==='no_scope'?'授权范围未确认，模拟提交被拦截。':'读回结束时间不符，停止交卡。')
      if(now==='pending'&&lookups)return tell('只能证明已受理，留待人工核对。没有第二次提交。')
      if(cmd){
        const key=cmd.getAttribute('data-tx-action')
        return tell((key==='lookup'?'结果待核，只能':'下一步请点')+'“'+labels[key]+'”。',cmd)
      }
      return tell('请查看演练结果。')
    }
    const confirm=find(/^入住 101(，稍后完成)?$/)
    if(confirm&&!saved)return tell('点“入住 101”保存虚构住单，房卡另行核对。',confirm)
    const open=find(/^入住$/)
    if(open&&!saved)return tell('点“入住”打开向导。可通过上方菜单切换场景和入口。',open)
    const tile=area.querySelector('button[aria-label="101 号客房"]')
    if(tile)return tell('在房态中点 101 房间。',tile)
    tell('正在加载合成记录…')
  }
  const observer=new MutationObserver(show)
  observer.observe(area,{childList:true,subtree:true,attributes:true,attributeFilter:['disabled','data-tx-drill','aria-busy']})
  area.addEventListener('change',()=>requestAnimationFrame(show))
  area.addEventListener('click',e=>{
    const el=e.target.closest('button,a,input,label,select,textarea')
    if(!el)return
    const back=el.tagName==='BUTTON'&&clean(el.innerText)==='返回住单'
    const box=el.tagName==='LABEL'&&el.contains(active)
    if(el!==active&&!back&&!box){
      e.preventDefault()
      e.stopPropagation()
      get('next').textContent=hold+' 请使用金色标记的控件或上方菜单。'
      return
    }
    if(back)waitForClose=false
    requestAnimationFrame(show)
  },true)
  window.fetch=async(path,opts)=>{
    try{
      ok(typeof path==='string'&&path.startsWith('/api/method/')&&opts?.method==='POST','非本地演练方法')
      const method=path.slice('/api/method/'.length), body=JSON.parse(opts.body)
      let value
      const data=saved?record.after:record.before
      if(Object.hasOwn(data,method)){
        value=data[method]
      }else if(method==='kamra.api.check_in'){
        ok(!saved&&body.reservation==='SYN-R','该笔入住已保存')
        saved=true
        value=record.save.message
        waitForClose=Boolean(record.save.lost)
      }else if(method==='kamra.tongxin_review.act'){
        ok(saved&&body.reservation==='SYN-R','请先入住')
        if(body.action==='inspect'){
          value=current||record.steps[0].reply.message
        }else{
          const step=record.steps.find(x=>x.body.action===body.action&&x.body.step_ref===current?.step_ref)
          ok(step&&step.body.operation===body.operation&&step.body.confirmed===body.confirmed&&!seen.has(step),
             '没有匹配的合成步骤')
          seen.add(step)
          submits=step.events[0]
          lookups=step.events[1]
          returns=step.events[2]
          value=step.reply.message
        }
        current=value
      }else throw Error('未录制的操作')
      update()
      if(method==='kamra.api.check_in'&&waitForClose)throw new TypeError('Synthetic response lost')
      return new Response(JSON.stringify({message:value}),{status:200,headers:{'Content-Type':'application/json'}})
    }catch(e){
      if(e.message!=='Synthetic response lost'){stopped=true;show()}
      throw e
    }
  }
  function refresh(reset=false){
    if(root)root.unmount()
    if(reset){
      record=suite.fixtures[pick.value]
      active=current=null
      submits=lookups=returns=0
      saved=stopped=false
      seen=new Set()
      window.localStorage.clear()
      setCurrentProperty('SYN-P')
    }
    waitForClose=false
    area.scrollTop=0
    root=createRoot(area,{onUncaughtError:fail,onRecoverableError:fail})
    const noop=()=>{}
    root.render(entry.value==='room'?<Rooms/>:<Detail row={{name:'SYN-R'}} onClose={noop} reload={noop}/>)
    update();show()
  }
  pick.onchange=()=>refresh(true)
  entry.onchange=()=>refresh(false)
  get('reset').onclick=()=>refresh(true)
  refresh(true)
}
