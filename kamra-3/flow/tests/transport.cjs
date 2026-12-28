'use strict'
// Local source only. All fetches are synthetic and observed before any I/O.
const path=require('node:path'), fs=require('node:fs'), assert=require('node:assert/strict')
const [base,after,modules,target]=process.argv.slice(2)
const esbuild=require(path.resolve(modules,'esbuild'))
async function run(dir,patched){
  const result=await esbuild.build({
    entryPoints:[path.resolve(dir,'frontend/src/lib/api.ts')],bundle:true,write:false,
    platform:'browser',format:'cjs',target:'es2022',nodePaths:[path.resolve(modules)],metafile:true,
    define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'translator', setup(b) { b.onResolve({filter:/^\.\/i18n$/},()=>({path:"in-memory",namespace:'test'}))
      b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const t = s => s'})) }}],
  })
  assert.ok(Object.keys(result.metafile.inputs).some(k=>k.endsWith('/lib/offline.ts')))
  const seen=[],notify=[]
  const data=new Map()
  const storage={getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k),get length(){return data.size},key:n=>[...data.keys()][n]}
  let test,attempt
  const redirects=[]
  const env={
    document:{cookie:'user_id=SYN-DESK'},window:{csrf_token:'SYN-CSRF',localStorage:storage,dispatchEvent:e=>notify.push(e.type)},
    localStorage:storage,BroadcastChannel:undefined,console:{warn(){}},Event,CustomEvent,
    setTimeout,clearTimeout,URLSearchParams,Response,
    async fetch(url,options) {
      if(url==='/api/method/kamra.api.csrf_token'){
        seen.push('refresh');return Response.json({message:'SYN-FRESH'})
      }
      assert.equal(options.method,'POST')
      assert.equal(options.credentials,'include')
      assert.ok(options.headers['X-Frappe-CSRF-Token'])
      assert.ok(url.startsWith('/api/method/'))
      redirects.push(options.redirect??'follow')
      seen.push('post');attempt++
      if(test==='drop'||(test==='drop-then-ok'&&attempt===1))throw new TypeError('synthetic response lost')
      if(test==='csrf'&&attempt===1)return new Response('CSRFTokenError',{status:400})
      if(test==='denied')return new Response('',{status:403})
      if(test==='unavailable')return new Response('',{status:503})
      if(test==='invalid')return new Response('{')
      return Response.json({message:{synthetic:true}})
    },
  }
  const unit={exports:{}}
  const vm=require('node:vm')
  vm.runInNewContext(result.outputFiles[0].text,{...env,module:unit,exports:unit.exports},{timeout:5000})
  const rows=[]
  const {call}=unit.exports
  const names=['kamra.api.check_in','kamra.checkin.issue_keys','kamra.tongxin_review.act','kamra.api.reservation_detail']
  for(const name of names) for(test of ['ok','denied','unavailable','invalid','drop-then-ok','drop','csrf']){
    attempt=0;seen.length=0;notify.length=0;redirects.length=0
    let returned=false
    try{const result=await call(name,{reservation:'SYN-R'});returned=result?.synthetic===true}catch(e){if(e.code==='ERR_ASSERTION')throw e}
    const canRetry=!patched || name===names[3]
    const again=canRetry&&['drop','drop-then-ok','csrf'].includes(test)
    assert.equal(attempt,again?2:1,name+' '+test+' '+JSON.stringify(seen))
    assert.ok(redirects.every(x=>x===(canRetry?'follow':'error')))
    assert.equal(returned,test==='ok'||(again&&test!=='drop'))
    assert.ok(!notify.includes('kamra:queue'))
    assert.ok(![...data.keys()].some(k=>k.includes('queue')))
    assert.equal(seen.includes('refresh'),test==='csrf'&&canRetry)
    rows.push({method:name,mode:test,calls:[...seen],returned})
  }
  return rows
}
;(async()=>{
  const a=await run(base,false)
  const b=await run(after,true)
  assert.deepEqual(a.slice(-7),b.slice(-7))
  console.log('Transport PASS',a.length,b.length,'including read-only controls. All requests synthetic.')
  console.log('Check-in lost response',a[4],b[4])
  fs.writeFileSync(target,JSON.stringify({before:a,after:b},null,2)+'\n',{flag:'wx'})
})().catch(e=>{console.error(e);process.exitCode=1})