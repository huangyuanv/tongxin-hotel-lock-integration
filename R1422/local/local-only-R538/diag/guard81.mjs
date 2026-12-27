// Shared by all sessions of one dedicated issuer composition, not a distributed lock.
export function singleIssuerGuard(bySession){
 if(typeof bySession!=='function')throw Error('session-guard-required');
 let held=false;
 return async(c,work)=>{
  if(held)throw Object.assign(Error('login-in-progress'),{automaticRetry:false});
  held=true;
  try{return await bySession(c,work)}finally{held=false}
 };
}
