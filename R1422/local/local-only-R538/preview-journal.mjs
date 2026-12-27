import {lstatSync,openSync,writeFileSync,fsyncSync,closeSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
// Isolated lab directory only. Immutable markers. Unreadable/torn records never grant a transition.
export function journal(dir,now=Date.now){
 const path=(id,state)=>{
  if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))throw Error('invalid id')
  return join(dir,id+'.'+state)
 }
 function identity(){
  const st=lstatSync(dir,{bigint:true,throwIfNoEntry:false})
  if(!st?.isDirectory()||!st.ino)throw Error('ledger-unavailable')
  return [st.dev,st.ino,st.birthtimeNs].join('/')
 }
 const original=identity()
 function verify(){if(identity()!==original)throw Error('ledger-replaced')}
 function lookup(id,known=true){
  verify()
  let row,state
  for(const stage of ['pending','reviewed','consumed']){
   let raw
   try{raw=readFileSync(path(id,stage),'utf8')}catch(e){if(e.code==='ENOENT')continue;throw e}
   const envelope=JSON.parse(raw);if(envelope?.schema!=='preview-v2'||envelope.stage!==stage)throw Error('ledger-version-unknown');const data=envelope.row
   if(data.operationId!==id||stage!==({pending:'reviewed',reviewed:'consumed'}[state]??'pending')||row&&!isDeepStrictEqual(row,data))throw Error('review required')
   row=data;state=stage
  }
  verify()
  let claim
  try{claim=JSON.parse(readFileSync(path(id,'claim'),'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
  if((claim!==undefined)!==(state==='consumed')||(claim!==undefined&&!isDeepStrictEqual(claim,row)))throw Error('ledger-consumption-uncertain')
  verify()
  if(known&&!state)throw Error('ledger-record-missing')
  return {row,state}
 }
 function advance(row,from,to){
  const prev=lookup(row.operationId,from!==undefined)
  if(prev.state!==from||from&&!isDeepStrictEqual(row,prev.row)||!Number.isSafeInteger(row.until)||row.until<=now())return false
  if(to==='consumed'){const fd=openSync(path(row.operationId,'claim'),'wx',0o600);try{if(row.until<=now()){writeFileSync(fd,JSON.stringify({schema:'preview-v2',stage:'expired-claim-review'}));fsyncSync(fd);throw Error('ledger-claim-expired-review')};writeFileSync(fd,JSON.stringify(row));fsyncSync(fd)}finally{closeSync(fd)}verify()}
  if(to==='consumed'&&row.until<=now())throw Error('ledger-claim-expired-review');
  let fd
  try{fd=openSync(path(row.operationId,to),'wx',0o600);writeFileSync(fd,JSON.stringify({schema:"preview-v2",stage:to,row}));fsyncSync(fd)}
  catch(e){if(e.code==='EEXIST')return false;throw e}
  finally{if(fd!==undefined)closeSync(fd)}
  verify();return true
 }
 return {lookup:id=>lookup(id,true),registerIssued:async r=>advance(r,undefined,'pending'),markReviewed:async r=>advance(r,'pending','reviewed'),consumeOnce:async r=>advance(r,'reviewed','consumed')}
}




