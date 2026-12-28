// Offline only. The supplied upstream snapshot and the review checkout stay untouched.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {copyFileSync,mkdirSync,mkdtempSync,readdirSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve,relative,isAbsolute,sep} from 'node:path'
import {fileURLToPath} from 'node:url'

const source=process.argv[2],bundle=process.argv[3]
assert.ok(source&&process.argv.length<=4,'node reopen-3/stages.mjs <clean 1e676ec directory> [patch directory]')
const repo=fileURLToPath(new URL('../',import.meta.url))
const work=mkdtempSync(join(tmpdir(),'review3-'))
const delta=relative(resolve(source),work)
assert.ok(isAbsolute(delta)||delta.startsWith('..'+sep),'use a separate upstream export')
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)))
Object.assign(env,{GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'})
function git(cwd,args,input){
 return execFileSync('git',['-c','core.autocrlf=false','-c','core.quotepath=false',...args],
  {cwd,input,env,windowsHide:true,maxBuffer:16000000})
}
const prev='3bfc076e6f5faae38eef5a4ac75d3bbffc26cda2'
const initial='3fdd91bee2fa18fcca4685d0f12166bdb0d8816c'
const trees={before:'305819b5111ebd698249d0e2022282ac862e539c',
 applied:'2c8f34c00539b535465ba135af77fa968118edca',fixed:'7d7e0b403ddb46b5a4ebd8780ccf694d042056cd'}
function patch(name,a,b,expected){
 const bytes=bundle?readFileSync(join(bundle,name)):git(repo,['diff','--no-ext-diff','--no-textconv',
  '--no-renames','--full-index','--binary','--diff-algorithm=myers','--src-prefix=a/','--dst-prefix=b/',a,b,'--','R1422'])
 if(bundle)assert.equal(createHash('sha256').update(bytes).digest('hex'),expected,'patch mismatch')
 return bytes
}
const cumulative=patch('delta.patch',initial,prev,'b635febf4405150e9f6da5c12f771b84ca8e51bc6e38d45ac305115139d15c69')
const follow=patch('follow.patch',prev,'HEAD','6053208eabeedc171fb2f2aaaa5d76d52838856e3fb626c92d8de13b5b4759b7')
const scratch=join(work,'scratch')
function copy(from,to,top=true){
 mkdirSync(to)
 for(const e of readdirSync(from,{withFileTypes:true})){
  if(top&&e.name==='.git')continue
  assert.ok(e.name.toLowerCase()!=='.git'&&(e.isFile()||e.isDirectory()),'unexpected path')
  const a=join(from,e.name),b=join(to,e.name)
  if(e.isFile())copyFileSync(a,b)
  else copy(a,b,false)
 }
}
function verify(state,name){
 const actual=git(scratch,['write-tree']).toString().trim()
 assert.equal(actual,trees[state],'wrong snapshot for '+state)
 assert.equal(git(scratch,['diff','--no-ext-diff','--name-only']).length,0)
 if(name)copy(scratch,join(work,name))
 console.log(name||'verified '+state,actual)
}
function apply(bytes,reverse=false){
 const args=['apply','--index','--whitespace=error',...reverse?['--reverse']:[]]
 git(scratch,[...args,'--check','-'],bytes)
 git(scratch,[...args,'-'],bytes)
}
copy(resolve(source),scratch)
git(scratch,['init','--quiet','--object-format=sha1'])
git(scratch,['add','--force','--all','--','.'])
verify('before','before')
apply(cumulative)
verify('applied','applied')
apply(cumulative,true)
verify('before','rollback')
apply(cumulative)
verify('applied')
apply(follow)
verify('fixed','fixed')
apply(follow,true)
verify('applied')
apply(cumulative,true)
verify('before')
console.log('Snapshots:',work)
for(const name of ['before','applied','rollback','fixed'])
 console.log('node --experimental-transform-types reopen-3/check.mjs '+ '"'+join(work,name,'R1422')+'"')
