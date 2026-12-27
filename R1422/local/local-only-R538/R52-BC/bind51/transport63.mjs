import {dispatch61} from './dispatch61.mjs'
// One transport per binding read. Recheck after the sender's asynchronous preparation.
export function transport63(options,{c,s,x,req,signal,transport}){
 let used=false
 return (url,init)=>{
  if(used)throw Error('binding-transport-consumed')
  used=true
  if(init?.signal!==signal||init.method!=='POST'||init.redirect!=='error')throw Error('binding-transport-invalid')
  const source=options.sources
  const guarded=dispatch61({...options,sources:{
   snapshot:source.snapshot,peek:(ctx,id)=>source.peek(ctx,id),
   sendReadOnly:()=>transport(url,init)
  }})
  return guarded(c,s,x,req,signal)
 }
}
