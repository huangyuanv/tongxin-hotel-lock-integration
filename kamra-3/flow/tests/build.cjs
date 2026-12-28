'use strict'
// Bundle source components and actual API code. Harnesses run as local HTML only.
const fs=require('node:fs'),path=require('node:path')
const [source,dest,modules,variant='flow',lang='en']=process.argv.slice(2)
if(!source||!dest||!modules||!['prior','flow'].includes(variant)||!['en','zh-CN'].includes(lang))throw Error('Arguments')
const src=path.resolve(source,'frontend/src')
const deps=path.resolve(modules)
const out=path.resolve(dest)
const probe=path.resolve(__dirname,'../../probe')
const lock=JSON.parse(fs.readFileSync(path.resolve(source,'frontend/package-lock.json'),'utf8')).packages
for(const m of ['esbuild','react','react-dom','scheduler','lucide-react']) {
  if(require(path.join(deps,m,'package.json')).version!==lock['node_modules/'+m].version)throw Error(m+' version')
}
const esbuild=require(path.join(deps,'esbuild'))
const alias={
  'test-language':'i18n/locales/zh-CN.json',
  'test-detail':'screens/ReservationDetail.tsx',
  'test-rooms':'screens/Rooms.tsx',
  'test-api':'lib/api.ts',
}
const ui=/^(?:\.\/|\.\.\/components\/)(?:ui\/(?:button|badge|sheet)|StepFlow|CheckInDialog|RoomDrawer|TongxinReview)$/
const allow=['../lib/rooms','../lib/floors','../lib/api','./api','./offline','../lib/i18n','./i18n',
  '../../lib/utils','../lib/utils','./utils','./button']
const plugin={name:'local-only',setup(build){
  build.onResolve({filter:/.*/},({path:p,importer})=>{
    if(Object.hasOwn(alias,p))return {path:path.join(src,alias[p])}
    if(/^(react|react-dom|scheduler|lucide-react)(\/.*)?$/.test(p)){
      const f=require.resolve(p,{paths:[path.dirname(deps)]})
      if(!f.startsWith(deps+path.sep))throw Error('Dependency root')
      return {path:f}
    }
    if(importer.startsWith(src+path.sep)){
      if(ui.test(p)||allow.includes(p))return
      if(['./dir','./locales'].includes(p))return {path:path.join(probe,'language.ts')}
      return {path:path.join(probe,'ui.tsx')}
    }
  })
}}
async function build(){
  const bundle=await esbuild.build({entryPoints:[path.join(__dirname,'drive.tsx')],bundle:true,
    platform:'browser',target:'es2022',jsx:'automatic',charset:'utf8',metafile:true,write:false,
    define:{'process.env.NODE_ENV':'"production"','__LANG__':JSON.stringify(lang),'__FLOW__':String(variant==='flow')},
    plugins:[plugin]})
  const names=Object.keys(bundle.metafile.inputs).map(x=>path.resolve(x))
  const must=['screens/ReservationDetail.tsx','screens/Rooms.tsx','components/RoomDrawer.tsx',
    'components/CheckInDialog.tsx','components/StepFlow.tsx','lib/i18n.ts','lib/api.ts','lib/offline.ts']
  if(variant==='flow')must.push('components/TongxinReview.tsx')
  for(const name of must)if(!names.includes(path.join(src,name)))throw Error('Missing '+name)
  const html='<!doctype html><html lang="'+lang+'"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; connect-src \'none\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
    '<title>Kamra · synthetic 101</title><link rel="stylesheet" href="app.css"><body><div id="app"></div><script src="fixture.js"></script><script src="app.js"></script></body></html>'
  fs.writeFileSync(path.join(out,'index.html'),html,{flag:'wx'})
  fs.writeFileSync(path.join(out,'app.js'),bundle.outputFiles[0].contents,{flag:'wx'})
  console.log(variant,lang,must.length,'pinned components and modules')
}
build().catch(e=>{console.error(e.message);process.exitCode=1})
