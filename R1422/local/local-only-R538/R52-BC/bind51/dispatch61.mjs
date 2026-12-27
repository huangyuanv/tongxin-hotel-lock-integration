const keys=['hotelId','actorId','sessionId','roomId','localIssuerId','scopeRevision','trustedRevision','epoch','deviceSeq','vendorIssuerId','vendorTenantRef','sessionRef']
export function dispatch61({contexts,currentLease,clock,isClosed,roomId,localIssuerId,sources}){
 if(['snapshot','peek','sendReadOnly'].some(k=>typeof sources?.[k]!=='function'))throw Error('binding-source-incomplete')
 return (c,s,x,req,signal)=>{
  const live=sources.peek(c,s)
  const lease=currentLease({...s,roomId,localIssuerId})
  const now=clock()
  signal.throwIfAborted()
  if(isClosed()||contexts.get(JSON.stringify([s.hotelId,s.actorId,s.sessionId]))!==c||
    !['hotelId','actorId','sessionId'].every(k=>s[k]===c.identity?.[k]&&s[k]===x[k])||
    x.roomId!==roomId||x.localIssuerId!==localIssuerId||lease?.active!==true||lease.epoch!==x.epoch||
    c.authenticated!==true||c.authenticationLeaseEpoch!==x.epoch||live?.authenticated!==true||
    live.authorized!==true||live.active!==true||!keys.every(k=>live[k]===x[k])||
    ![live.expiresAt,c.authenticationExpiresAt,x.expiresAt,now].every(Number.isSafeInteger)||
    x.expiresAt!==Math.min(live.expiresAt,c.authenticationExpiresAt)||x.expiresAt<=now||
    req.method!=='apartmentHasBindCredit'||req.readOnly!==true)throw Error('current-binding-not-authorized')
  return sources.sendReadOnly(c,s,x,req,signal)
 }
}
