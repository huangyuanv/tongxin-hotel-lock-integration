import {createPrivateApartmentBindingSender} from './private-apartment-binding-sender.mjs'
import {transport63} from './transport63.mjs'
export function sender64(options,{endpointContract,tokenProvider,msgIdProvider,transport}){
 return (c,s,x,req,signal)=>{
  const request=transport63(options,{c,s,x,req,signal,transport})
  const send=createPrivateApartmentBindingSender({endpointContract,tokenProvider,msgIdProvider,request,clock:options.clock})
  return send(req,{signal})
 }
}
