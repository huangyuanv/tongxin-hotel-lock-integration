import {terminalState} from '../rev2/terminal52.mjs'
export function diagnostic(login,report,input=process.stdin,output=process.stdout){
 function observe(stage){
  const reason=terminalState(input,output)
  try{Promise.resolve(report({stage,reason})).catch(()=>{})}catch{}
  return reason
 }
 observe('adapter-created')
 return async function(...args){
  if(observe('adapter-entered')!=='capabilities-present-not-interaction-proof')throw Error('local-login-ports-required')
  return login(...args)
 }
}
export function terminal97(src){
 const path='./R52-BC/rev2/terminal52.mjs'
 if(src.split(path).length!==2)throw Error('terminal-anchor')
 return src.replace(path,'./R52-BC/bind51/terminal97.mjs')
}
