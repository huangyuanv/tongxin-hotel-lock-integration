import {appendFile} from 'node:fs/promises'
import {observed} from './link.mjs'
export function queryLog(file,build,output){
 let tail=Promise.resolve()
 const emit=observed(line=>{
  const row=JSON.stringify({...JSON.parse(line),at:new Date().toISOString(),event:'issuer-query',build,pid:process.pid})
  const writing=tail.then(()=>appendFile(file,row+'\n',{mode:0o600}))
  tail=writing.catch(()=>{})
  try{output(row)}catch{}
  return writing
 })
 emit.flush=async()=>{
  while(emit.stats().pending>0){await new Promise(resolve=>setImmediate(resolve));await tail}
  return emit.stats()
 }
 return emit
}

