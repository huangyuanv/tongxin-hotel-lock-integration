// Register inside the authenticated product router, after its employee and audit checks.
export function inspectionEntry(hotelId,host){
 if(!Number.isSafeInteger(hotelId)||hotelId<1)throw Error('invalid-hotel')
 const fail=(status,reason)=>({status,body:{reason,automaticRetry:false},errorReason:reason,result:status>=500?'failed':'denied'})
 return {method:'POST',pattern:new RegExp('^/api/hotels/'+hotelId+'/room-card/inspect-once$'),
 route:{action:'card.inspect_once',targetType:'card',needsBody:true,pathHotelId:()=>hotelId,
 async run({session,body,url}){
  if(!session||session.hotelId!==hotelId||session.mustChangePassword!==false)return fail(403,'permission')
  if(!url||url.search||!body||Object.keys(body).length!==1||!Object.hasOwn(body,'confirmation')||body.confirmation!=='READ_CARD_ONCE')return fail(400,'confirmation')
  try{
   const id=host.prepare(session)
   const {status,body:data}=await host.dispatch(session,id,{method:'POST',body})
   if(status===503&&data?.reason==='inspection-limit')return fail(503,'inspection-limit');if(status!==200)return fail([400,403,408,409].includes(status)?status:503,status===403?'permission':'read-unconfirmed')
   const n=data.entries;if(Number.isSafeInteger(n)&&n>64)return fail(503,'inspection-limit')
   if(!['guest','absent'].includes(data.cardTypeState))return fail(503,'invalid-card-type-summary')
   if(data.readConfirmed!==true||data.blankVerified!==false||data.writeAuthorized!==false||!(n===null||Number.isSafeInteger(n)&&n>=0))return fail(503,'invalid-summary')
   return {status:200,result:'success',body:{readConfirmed:true,cardTypeState:data.cardTypeState,entries:n,blankVerified:false,writeAuthorized:false}}
  }catch(e){return e?.message==='already-prepared'?fail(409,'busy'):fail(503,'read-unconfirmed')}
 }}}
}
