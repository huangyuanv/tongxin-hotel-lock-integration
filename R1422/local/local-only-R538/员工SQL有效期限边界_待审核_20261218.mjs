// Pure upper-bound calculation. Inputs must come from the same locked SQL snapshot.
// Matches RoleTemplateRepository: credential keeps ISO time; template keeps DATE only.
export function effectiveAuthorizationExpiry({sessionExpiresAt,credentialValidTo,templateValidTo,now}){
 const deny=()=>{throw Error('employee-authorization-expired-or-invalid')};
 if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(sessionExpiresAt))deny();
 const bound=(raw,dateOnly)=>{
  if(raw===null||raw===undefined)return Infinity;
  let s;if(raw instanceof Date){if(!Number.isFinite(raw.getTime()))deny();s=raw.toISOString();}else{s=String(raw);}
  if(!s.trim())return Infinity;
  if(dateOnly)s=s.trim().slice(0,10);
  const n=Date.parse(s);if(!Number.isSafeInteger(n))deny();return n;
 };
 const expiry=Math.min(sessionExpiresAt,bound(credentialValidTo,false),bound(templateValidTo,true));
 if(expiry<=now)deny();return expiry;
}
