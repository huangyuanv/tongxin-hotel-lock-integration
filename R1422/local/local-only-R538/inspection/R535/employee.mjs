import {privateInspection} from '../R533/private.mjs'
export function employeeReader({hotelId,roomId,localIssuerId,employee,currentEmployee,currentLease,withRead,confirmedMapping,bindingSender,query}){
 return async(session,signal)=>{
  if(session.hotelId!==hotelId||![session.sessionId,session.credentialId].every(v=>Number.isSafeInteger(v)&&v>0))throw Error('read-not-authorized')
  const identity=Object.freeze({hotelId,roomId,localIssuerId,actorId:session.credentialId,sessionId:session.sessionId})
  const epoch=currentLease(identity)?.epoch
  const check=async i=>{
   if(i!==identity||!Number.isSafeInteger(epoch))return false
   const result=await employee(i)
   if(result!==true)return false
   const active=(await currentEmployee(i))?.authenticated===true
   const lease=currentLease(i)
   return active&&lease?.active===true&&lease.epoch===epoch
  }
  if(!await check(identity))throw Error('read-not-authorized')
  return privateInspection({hotelId,roomId,localIssuerId,withRead,confirmedMapping,bindingSender,query,assertEmployee:check})(identity,signal)
 }
}

