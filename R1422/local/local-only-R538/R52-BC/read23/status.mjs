import {readLocal} from '../read22/read.mjs';
// One factory per composition. No request-supplied query parameters.
export function bindStatus({hotelId,roomId,localIssuerId,guard,lookup,authorize,lease,clock,query}){
 const scope=Object.freeze({hotelId,roomId,localIssuerId});
 const matches=x=>x?.hotelId===hotelId&&x.roomId===roomId&&x.localIssuerId===localIssuerId;
 return async function status(i){
  if(!matches(i)||i.actorId==null||i.sessionId==null)throw Error('scope-mismatch');
  const {actorId,sessionId}=i;
  const key=Object.freeze({...scope,actorId,sessionId});
  const same=x=>x?.hotelId===hotelId&&x.actorId===actorId&&x.sessionId===sessionId;
  const c=lookup(key);
  const current=()=>c&&same(c.identity)&&matches(i)&&same(i)&&lookup(key)===c?c:null;
  if(!c||current()!==c)throw Error('identity-mismatch');
  const employee=async()=>{
   const result=await authorize(key);
   if(result!==true||current()!==c)throw Error('permission-unconfirmed');
  };
  return readLocal({guard,c,scope,query,employee,lease:()=>lease(key),clock,current});
 };
}
