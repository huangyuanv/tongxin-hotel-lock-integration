import {employeeReader} from '../R535/employee.mjs'
import {inspectionScope} from '../R526/scope.mjs'
import {createInspectionHost} from '../R518/inspection.mjs'
export function makeInspection(p){
 const {hotelId,roomId,localIssuerId,access}=p
 const id=s=>({hotelId:s.hotelId,actorId:s.credentialId,sessionId:s.sessionId,roomId,localIssuerId})
 const host=createInspectionHost({hotelId,roomId,access,
  currentEmployee:s=>p.currentEmployee(id(s)),currentLease:s=>p.currentLease(id(s)),issuerMatches:s=>p.live(id(s)),
  async readOnly(s,signal){
   const i=id(s)
   if(!p.live(i))throw Error('read-not-authorized')
   return p.inspect(i,signal,async(scope,bindingSender,query)=>{
    const read=employeeReader({...p,employee:async who=>p.live(who)&&await p.employee(who)===true,
     withRead:(_,run)=>run(scope),bindingSender,query})
    return read(s,signal)
   })
  }
 })
 return inspectionScope(hotelId,host)
}
