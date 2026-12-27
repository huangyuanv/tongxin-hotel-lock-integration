import {scopedReader} from '../R529/scoped.mjs'
// Caller supplies a private, non-reentrant service.withRead closure. No station queue here.
export function privateInspection({hotelId,roomId,localIssuerId,withRead,assertEmployee,confirmedMapping,bindingSender,query}){
 return scopedReader({hotelId,roomId,localIssuerId,withAuthorizedRead:(owner,signal,run)=>
  withRead(owner,async scope=>{
   let used=false
   const check=()=>{signal.throwIfAborted();if(!scope||scope.scopeKind!=='authenticated-account-bound-issuer-single-room'||!Number.isSafeInteger(scope.expiresAt)||scope.expiresAt<=Date.now())throw Error('scope-ended')}
   const mapping=async who=>{
    check()
    const m=await confirmedMapping(who)
    check()
    if(!['vendorIssuerId','deviceSeq','vendorRoomId','localDeviceId'].every(k=>m?.[k]!=null&&m[k]===scope[k]))throw Error('read-not-authorized')
    return m
   }
   const response=await run({
    assertAuthorized:async who=>{check();const ok=await assertEmployee(who);check();return ok===true},
    readConfirmedMapping:mapping,bindingSender,
    readCardOnce:async()=>{
     check()
     if(used)throw Error('duplicate-read')
     used=true
     const parsed=await query('apartmentReadCardNo','1.2',{},{signal})
     check()
     return Response.json(parsed)
    }
   })
   check()
   return response
  })})
}


