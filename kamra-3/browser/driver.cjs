'use strict'
// Tests only. This runs the production build with an isolated browser context per case.
// No remote target, saved login or arbitrary HTTP forwarding is accepted.
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const [python, build, scratch, executablePath, lang, jobs='1'] = process.argv.slice(2)
assert(['1','2'].includes(jobs))
const { chromium } = require(path.join(build, 'node_modules/playwright'))
const groups = JSON.parse(fs.readFileSync(path.join(scratch, 'plan.json'), 'utf8'))
const origin = 'https://kamra-drill.invalid'
const zh = lang === 'zh-CN'
const arrival = 'kamra.api.check_in'
const drill = 'kamra.tongxin_review.act'
const detail = 'kamra.api.reservation_detail'
const board = 'kamra.rooms.rooms_board'
const drawer = 'kamra.rooms.room_detail'
const methods = new Set([arrival, drill, detail, board, drawer, 'kamra.checkin.checkin_flow'])
const assets = '/assets/kamra/frontend/'
const routes = {detail:'/kamra/reservations', room:'/kamra/room-board'}
const original = zh ? '入住' : 'Check in'
const confirm = zh ? /^入住 101(，稍后完成)?$/ : /^Check in to (room )?101(, finish later)?$/
const held = /Check-in result unknown|入住结果待核/
const arrived = /SYNTHETIC is checked in to room 101|SYNTHETIC 已入住 101/
const handed = /handed over|已交接/
const unverified = /Tongxin key issuance not verified|同欣房卡尚未核实/
const args = {timeout: 10000}

const common = {
  'kamra.api.whoami': {user:'SYN-DESK',full_name:'Desk',roles:['Front Desk'],can:{
    Reservation:['read','check_in_out','guided_check_in','handle_stays'],Room:['read'],Property:['read']}},
  'kamra.api.my_properties': [{name:'SYN-P',property_name:'Sample'}],
  'kamra.public_api.site_info': {demo_mode:false,version:'2.8.16',languages:['en','zh-CN']},
  'kamra.api.property_locale': {currency:'CNY',currency_symbol:'¥',locale:'zh-CN',tax_label:'Tax'},
  'kamra.api.enabled_modules': [],
  'kamra.api.cashier_pin_status': {required:false,unlocked:false,has_pin:false},
  'kamra.languages.enabled_ui_languages': {enabled:['en','zh-CN'],default:'en'},
  'kamra.whats_new.unseen_tours': [],
  'kamra.apps.my_apps': [],
  'kamra.notifications.bell': {modules:[],unread:0,items:[]},
  'kamra.sso.options': {password_login:true,providers:[],other_ways:false},
  'kamra.assistant.assistant_status': {enabled:false},
  'kamra.api.linked_records': {guest:null,folios:[],reservations:[],group_booking:null,event:null,company:null},
  'kamra.api.stay_instructions': [],
}

function startWorker(group, label, mode) {
  const child = spawn(python, ['-B', '-X', 'utf8', path.join(__dirname, 'worker.py'),
    build, scratch, group, label, mode], {stdio:['pipe','pipe','inherit'], windowsHide:true})
  const closed = new Promise(resolve => child.once('close', resolve))
  const lines = createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  async function receive() {
    const line = await lines.next()
    assert(!line.done, 'No response from local worker')
    return JSON.parse(line.value)
  }
  let next = receive().then(msg => assert.deepEqual(msg,{hello:label,mode}))
  const post = data => {
    next = next.then(async () => {
      child.stdin.write(JSON.stringify(data)+'\n')
      return receive()
    })
    return next
  }
  return {
    post,
    async end(cmd) {
      const result = await post({cmd})
      child.stdin.end()
      assert.equal(await closed, 0, 'Fixture did not exit cleanly')
      return result
    },
    abort() { if (child.exitCode === null) child.kill() },
    ready() { return next },
  }
}

async function scenario(browser, group, row) {
  const {label, entry, steps, prior} = row
  const baseline = group === 'baseline'
  const preEscape = baseline && entry === 'detail' && (row.escape || row.busy_escape)
  const dist = path.join(build, prior ? 'prior' : baseline ? 'flow' : 'nested', 'kamra/public/frontend')
  const ctx = await browser.newContext({serviceWorkers:'block',timezoneId:'Asia/Shanghai',
    locale:zh ? 'zh-CN' : 'en-US', viewport:{width:1366,height:850}, acceptDownloads:false})
  let worker = startWorker(group, label, 'begin')
  let current = entry, stage = 'start', fault = null, pressed = null, afterClose = null
  let rejectError
  const failure = new Promise((_,reject) => {rejectError=reject})
  function stop(e) {
    if (fault) return
    fault = e
    rejectError(e)
  }
  const issued = [], handled = [], losses = []
  const button = name => page.getByRole('button',{name,exact: typeof name==='string'})
  const events = method => handled.filter(x=>x===method).length
  const panel = state => page.locator('[data-tx-drill="'+state+'"][aria-busy=false]')
  const control = action => page.locator('[data-tx-action="'+action+'"]')
  const dialogs = () => page.getByRole('dialog').count()
  const page = await ctx.newPage()
  page.setDefaultTimeout(args.timeout)
  page.on('pageerror', stop)
  page.on('dialog', async d=>{await d.dismiss();stop(new Error('Unexpected dialog'))})
  page.on('request', request=>{
    const u = new URL(request.url())
    if (u.pathname.startsWith('/api/method/')) {
      const m = u.pathname.split('/').pop()
      if (methods.has(m)) issued.push(m===drill ? request.postDataJSON().action : m)
    }
  })
  const serve = async route => {
    const request = route.request(), url = new URL(request.url())
    assert.equal(url.origin,origin,'Non-fixture origin')
    const p = decodeURIComponent(url.pathname)
    if (Object.values(routes).includes(p)) {
      assert.equal(request.method(),'GET')
      return route.fulfill({path:path.join(dist, 'index.html'), headers:{
        'Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'self' data: blob:; connect-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
      }})
    }
    if (p.startsWith(assets)) {
      const name = p.slice(assets.length)
      if (/^assets\/notification-[\w-]+\.mp3$/.test(name)) return route.fulfill({status:204})
      assert(/^(assets\/)?[A-Za-z0-9_.-]+\.(js|css|webmanifest|png|svg|woff2)$/.test(name), 'Unexpected asset '+name)
      const file = fs.realpathSync(path.join(dist,name))
      assert(file.startsWith(fs.realpathSync(dist)+path.sep), 'Asset outside fixture')
      return route.fulfill({path:file})
    }
    if (p==='/socket.io/') return route.abort()
    if (p==='/api/resource/Reservation' || p==='/api/resource/Reservation/SYN-R') {
      assert.equal(request.method(),'GET')
      const item = await worker.post({cmd:'row'})
      if (p.endsWith('/Reservation')) {
        const conditions = JSON.parse(url.searchParams.get('filters') || '[]')
        assert(conditions.some(c=>c[0]==='property' && c[2]==='SYN-P'))
        return route.fulfill({json:{data:[item]}})
      }
      return route.fulfill({json:{data:item}})
    }
    assert(p.startsWith('/api/method/'), 'Unrecognized path '+p)
    const method = p.slice('/api/method/'.length)
    if (Object.hasOwn(common,method)) return route.fulfill({json:{message:common[method]}})
    if (method==='kamra.api.stay_rates') {
      const {status} = await worker.post({cmd:'row'})
      return route.fulfill({json:{message:{reservation:'SYN-R',status,can_set:false,editable:false,nights:[]}}})
    }
    assert(methods.has(method), 'Unrecognized method '+method)
    assert.equal(request.method(),'POST')
    assert.equal(request.headers()['x-frappe-csrf-token'],'SYNTHETIC-TEST')
    const params = request.postDataJSON()
    const key = method===drill ? params.action : method
    handled.push(key)
    const reply = await worker.post({cmd:'call',method,params})
    if (row.busy_escape && method===arrival) {
      await page.keyboard.press('Escape')
      await delay(120)
      pressed=await dialogs()
      assert.equal(pressed, preEscape ? 0 : entry==='detail' ? 2 : 1, 'Unexpected close while saving')
    }
    if (reply.lost) {
      losses.push(key)
      return route.abort('connectionreset')
    }
    if (reply.late) await delay(1200)
    return route.fulfill({status:reply.status||200,
      json:reply.csrf ? {exc_type:'CSRFTokenError'} : {message:reply.message}})
  }
  const getBody = () => page.locator('body').innerText()
  const open = async (which, expect) => {
    stage='open '+which+' '+expect
    const count = events(arrival)+events('submit')
    current=which
    await page.goto(origin+routes[which], {waitUntil:'domcontentloaded'})
    if (which==='detail') await page.getByText('SYN-R',{exact:true}).click()
    else await button(zh ? '101 号客房' : 'Room 101').click()
    if (expect==='idle') await panel('idle').waitFor()
    else if (expect==='only_hold') {
      await page.getByText(unverified).first().waitFor()
      assert.equal(await page.locator('[data-tx-drill]').count(),0)
    } else await button(original).waitFor()
    if (expect==='idle'||expect==='only_hold') assert.equal(await button(original).count(),0)
    assert.equal(events(arrival)+events('submit'),count,'Reopening posted a write')
  }
  async function closeControls(){
    // Check the shared Sheet behavior with and without the Tongxin panel. Neither
    // cancellation can dispatch an arrival. Do not skip hit-testing or force clicks.
    stage='ordinary Escape'
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').last().waitFor({state:'hidden'})
    await page.waitForFunction(()=>document.body.style.overflow==='',null,args)
    if (entry==='detail') await page.getByText('SYN-R',{exact:true}).click()
    else await button(zh ? '101 号客房' : 'Room 101').click()
    await button(original).click()
    await button(confirm).waitFor()
    stage='cancel before submission'
    if (row.case==='manual')
      await page.getByRole('dialog').last().locator(zh?'button[aria-label="关闭"]':'button[aria-label="Close"]').click()
    else await page.keyboard.press('Escape')
    await button(confirm).waitFor({state:'hidden'})
    await button(original).waitFor()
    assert.equal(await dialogs(),1)
    await page.waitForFunction(()=>document.body.style.overflow==='hidden',null,args)
    assert.equal(events(arrival),0)
  }
  const enter = async () => {
    stage='enter'
    await button(original).click()
    await button(confirm).waitFor()
    const count = await dialogs()
    assert.equal(count,entry==='detail' ? 2 : 1,'Unexpected check-in dialog stack')
    await button(confirm).click()
    if (preEscape && row.busy_escape) {
      await page.getByRole('dialog').last().waitFor({state:'hidden'})
      for (let i=0;i<120 && pressed===null;i++) await delay(20)
      assert.equal(pressed,0)
      await delay(200)
      assert.equal(await dialogs(),0)
      return
    }
    const lost=['save_lost','save_no_reply','no_ack_reopen','save_close'].includes(row.case)
    await page.getByText(lost ? held : arrived).first().waitFor()
    if (lost) assert.equal(await button(confirm).count(),0)
    assert.equal(handed.test(await getBody()),row.case==='manual','Key handover status')
    if (prior || lost || ['disabled','manual'].includes(row.case))
      assert.equal(await page.locator('[data-tx-drill]').count(),0)
    else await panel('idle').waitFor()
  }
  const close = async want => {
    const before = [events(detail),events(board),events(drawer)]
    if (row.escape) await page.keyboard.press('Escape')
    else await button(zh ? '返回住单' : 'Return to stay').click()
    if (preEscape) {
      await page.getByRole('dialog').last().waitFor({state:'hidden'})
      afterClose=await dialogs()
      assert.equal(afterClose,0)
      return
    }
    if (want==='idle') await panel('idle').waitFor()
    else await button(original).waitFor()
    afterClose=await dialogs()
    assert.equal(afterClose,1,'An outer stay should remain open')
    if (!baseline) assert.equal(await page.locator('body').evaluate(b=>b.style.overflow),'hidden')
    const targets=current==='detail' ? [[detail,0]] : [[board,1],[drawer,2]]
    for (const [m,i] of targets) assert(events(m)>before[i],'Did not refresh '+m)
  }
  const action = async (name, want) => {
    const ctl = control(name)
    await ctl.waitFor()
    const priorCalls = events(name)
    const box = page.locator('[data-tx-drill] input[type=checkbox]')
    if (['reserve','submit'].includes(name)) {
      assert(!await box.isChecked() && await ctl.isDisabled(),'Missing explicit consent')
      await box.check()
    } else assert.equal(await box.count(),0)
    await ctl.click()
    if (want==='unmounted') {
      // The route has a deliberately delayed reply. Navigate only after interception.
      for(let i=0;i<120 && events(name)===priorCalls;i++) await delay(20)
    } else await panel(want).waitFor()
    assert.equal(events(name),priorCalls+1,'Unexpected request count: '+name)
    if (['pending','uncertain'].includes(want)) {
      assert.equal(await control('submit').count(),0)
      assert.equal(await control(want==='pending'?'lookup':'inspect').count(),1)
    }
    if (['sample_match','closed','blocked','not_sent'].includes(want))
      assert.equal(await page.locator('[data-tx-action]').count(),0)
    if (want==='sample_match') assert.match(await getBody(),/No physical card|未发放或核实实体卡/)
  }
  async function exercise(){
    await worker.ready()
    await ctx.routeWebSocket(/.*/, socket=>socket.close())
    await ctx.addInitScript(locale=>{
      if (location.origin !== 'https://kamra-drill.invalid') return
      localStorage.setItem('kamra_property','SYN-P')
      localStorage.setItem('kamra-lang',locale)
      window.csrf_token='SYNTHETIC-TEST'
    },lang)
    await ctx.route('**/*',r=>serve(r).catch(err=>{stop(err);return r.abort().catch(()=>{})}))
    await open(entry,'confirmed')
    const controls=group==='flow' && ['match','manual'].includes(row.case)
    if (controls) await closeControls()
    await enter()
    for (const [name, want] of steps) {
      stage=name+' -> '+want
      if (preEscape && row.busy_escape) break
      if (name==='close') {
        await close(want)
        if (preEscape) break
      } else if (name==='reopen') {
        await button(original).click()
        await page.getByText(held).first().waitFor()
        assert.equal(await button(confirm).count(),0)
      } else if (name==='other' || name==='restart') {
        if (name==='restart') {
          // End this process before spawning another. Do not provision a new ledger.
          await page.goto('about:blank')
          assert((await worker.end('checkpoint')).persisted)
          worker=startWorker(group,label,'resume')
          await worker.ready()
        }
        await open(current==='detail'?'room':'detail',want)
      } else await action(name,want)
      if (name!=='restart' || want!=='unconfirmed') assert(!handed.test(await getBody()))
    }
    stage='counts'
    if (losses.length || row.case==='late_response') await delay(1250)
    const state=await page.locator('[data-tx-drill]').first().getAttribute('data-tx-drill',
      {timeout:300}).catch(()=>null) || 'hidden'
    const ledger=await worker.end('finish')
    assert.deepEqual(handled,issued,'Browser and handler counts differ')
    assert.equal(events(arrival),ledger.arrivalPosts)
    assert(events('submit')<=1)
    assert.equal(events('lookup'),ledger.lookup)
    assert.equal(events('readback'),ledger.readback)
    const result = {label, ...ledger, closeControls:controls, browserSubmit:events('submit'), losses, finalPanel:state,
      dialogsAfterBusyEscape:pressed, dialogsAfterClose:afterClose}
    if (row.expected) for(const [k,v] of Object.entries(row.expected)){
      if(k!=='case')assert.equal(result[k],v,'Different '+k+' for '+label)
    }
    if (group==='restart' && row.restart==='storage') assert.equal(state,'hidden')
    if (fault) throw fault
    return result
  }
  try {
    return await Promise.race([exercise(),failure])
  } catch(e) {
    console.error('STOP', group, label, stage, 'observed',handled.join(','))
    console.error((await getBody().catch(()=>'' )).slice(-430))
    throw e
  } finally {
    worker.abort()
    await ctx.close()
  }
}

async function run(){
  const browser = await chromium.launch({executablePath:executablePath||undefined,headless:true,chromiumSandbox:true})
  try{
    const report={engine:browser.version(),lang,cases:{}}
    for (const [name,rows] of Object.entries(groups)) {
      const result=[]
      for(let i=0; i<rows.length; i+=Number(jobs)){
        const batch=rows.slice(i,i+Number(jobs))
        const outcomes=await Promise.allSettled(batch.map(row=>scenario(browser,name,row)))
        for(const item of outcomes){
          if (item.status==='rejected') throw item.reason
          result.push(item.value)
          fs.appendFileSync(path.join(scratch,'progress.jsonl'),JSON.stringify({group:name,...item.value})+'\n')
        }
        if (result.length%10===0 || result.length===rows.length)
          console.log(name,result.length,'/',rows.length)
      }
      report.cases[name]=result
    }
    fs.writeFileSync(path.join(scratch,'browser.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  }finally{await browser.close()}
}
run().catch(e=>{console.error(e.message.slice(0,780));process.exitCode=1})
