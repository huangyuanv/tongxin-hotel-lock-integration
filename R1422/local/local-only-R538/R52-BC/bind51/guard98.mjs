export async function guard98(read,{input,output,signal}){
 const controller=new AbortController()
 const stop=()=>controller.abort()
 const events=['error','close','finish']
 const check=()=>{
  if(controller.signal.aborted||signal?.aborted||output.destroyed||output.writableEnded||output.writable===false||output.errored)throw Error('local-terminal-unavailable')
 }
 check()
 try{
  for(const e of events)output.on(e,stop)
  check()
  const view={get isTTY(){return output.isTTY},get columns(){return output.columns},write(data){if(controller.signal.aborted)return false;return output.write(data)}}
  const result=await read({input,output:view,signal:signal?AbortSignal.any([signal,controller.signal]):controller.signal})
  check()
  return result
 }finally{
  for(const e of events)output.removeListener(e,stop)
 }
}
export function patch98(src){
 const key='privateInput=await readForm({input,output,signal:combined})'
 if(src.split(key).length!==2)throw Error('form-anchor')
 return "import {guard98} from '../R52-BC/bind51/guard98.mjs';\n"+src.replace(key,key.replace('readForm({','guard98(readForm,{'))
}

