'use strict'
const path = require('node:path')
const fs = require('node:fs')
const [upstream, output, mode='baseline', shot='', locale='en'] = process.argv.slice(2)
if (!upstream || !output || !['baseline','guarded'].includes(mode)) throw Error('Expected source, output and mode')
const src = path.resolve(upstream,'frontend/src')
const out = path.resolve(output)
const esbuild = require(process.env.KAMRA_ESBUILD || 'esbuild')
const packageRoot = path.resolve(process.env.KAMRA_NODE_MODULES || 'deps/node_modules')
const expected = JSON.parse(fs.readFileSync(path.resolve(upstream,'frontend/package-lock.json'),'utf8')).packages
if (esbuild.version!==expected['node_modules/esbuild'].version) throw Error('esbuild version')
for (const mod of ['react','react-dom','scheduler','lucide-react']) {
  if (require(path.join(packageRoot,mod,'package.json')).version !== expected['node_modules/'+mod].version) throw Error(mod)
}
const originalUI = /^(?:\.\/|\.\.\/components\/)(?:ui\/(?:button|badge|sheet)|StepFlow|CheckInDialog)$/
const resolveFixture = {
  name: 'only-reviewed-components',
  setup(build) {
    build.onResolve({filter:/.*/}, args => {
      if (args.path === 'test-fixture') return {path:path.join(out,'fixtures.json')}
      if (args.path === 'test-language') return {path:path.join(src,'i18n/locales/zh-CN.json')}
      if (args.path === 'test-settings') return {path:path.join(src,'screens/settings/ModulePage.tsx')}
      if (args.path === 'test-rooms') return {path:path.join(src,'screens/Rooms.tsx')}
      if (args.path === 'test-detail') return {path:path.join(src,'screens/ReservationDetail.tsx')}
      if (/^(react|react-dom|scheduler|lucide-react)(\/.*)?$/.test(args.path)) {
        const file = require.resolve(args.path,{paths:[path.dirname(packageRoot)]})
        if(!file.startsWith(packageRoot+path.sep)) throw Error('Unexpected dependency '+file)
        return {path:file}
      }
      if (args.importer.startsWith(src+path.sep)) {
        if (args.path === './api' && args.importer.endsWith('ModulePage.tsx')) return
        if (['../../components/ui/card','../../components/ui/switch'].includes(args.path)) return
        if (originalUI.test(args.path) || ['../lib/rooms','../lib/floors','../components/RoomDrawer','../lib/i18n','../../lib/i18n','../../lib/utils','../lib/utils','./button'].includes(args.path)) return
        if (['./dir','./locales'].includes(args.path)) return {path:path.resolve(__dirname,'language.ts')}
        return {path:path.resolve(__dirname,'ui.tsx')}
      }
    })
  },
}
async function run() {
  const result=await esbuild.build({
    entryPoints:[path.resolve(__dirname,'run.tsx')],bundle:true,write:false,
    platform:'browser',target:'es2022',jsx:'automatic',charset:'utf8',metafile:true,
    define:{'process.env.NODE_ENV':'"production"','__GUARDED__':String(mode==='guarded'),'__SHOT__':JSON.stringify(shot),'__LANG__':JSON.stringify(locale)},
    plugins:[resolveFixture],
  })
  const names=Object.keys(result.metafile.inputs).map(s=>path.resolve(s))
  for(const id of ['components/StepFlow','components/CheckInDialog','screens/ReservationDetail','screens/Rooms','components/RoomDrawer','screens/settings/ModulePage']) {
    if(!names.includes(path.join(src,id+'.tsx'))) throw Error(id+' missing from bundle')
  }
  const opts = {flag:'wx'}
  fs.writeFileSync(path.join(out,'app.js'),result.outputFiles[0].contents,opts)
  fs.writeFileSync(path.join(out,'index.html'),'<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; connect-src \'none\'; base-uri \'none\'; form-action \'none\'"><title>Offline review</title><link rel="stylesheet" href="app.css"><div id="app"></div><script src="app.js"></script>',opts)
  console.log(mode, names.filter(s=>s.startsWith(src+path.sep)).map(s=>path.basename(s)))
}
run().catch(err=>{console.error(err.message);process.exitCode=1})
