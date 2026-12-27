export function observation(sink){
 return async event=>{
 if(['adapter-entered','response-received','response-parsed'].includes(event?.queryPhase)){
  await sink(JSON.stringify({queryPhase:event.queryPhase}));return
 }
 if(["service-closed","manufacturer-unconfirmed","context","identity","scope","unconfirmed","epoch","invalid-expiry","expired","adapter"].includes(event?.authStage)){await sink(JSON.stringify({authStage:event.authStage}));return}
 if(['before-dispatch','after-response','transport-refresh'].includes(event?.snapshotPhase)){
  await sink(JSON.stringify({snapshotPhase:event.snapshotPhase}));return
 }
  if(['missing','multiple','invalid-result','invalid-revision','invalid-fields'].includes(event?.registrationStage)){
   await sink(JSON.stringify({registrationStage:event.registrationStage}));return
  }
  const method=['binding-example','query','unknown'].includes(event?.method)?event.method:'unknown';
  const code=Number.isSafeInteger(event?.code)?event.code:null;
  const idOK=typeof event?.idOK==='boolean'?event.idOK:null;
  if(['invalid-payload','http-error'].includes(event?.issue)&&Number.isInteger(event.httpStatus)&&event.httpStatus>=100&&event.httpStatus<=599){
   await sink(JSON.stringify({method,code,idOK,httpStatus:event.httpStatus,issue:event.issue}));return
  }
  await sink(JSON.stringify({method,code,idOK}));
 };
}

