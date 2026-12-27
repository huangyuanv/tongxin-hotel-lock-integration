import {localStatus} from '../local06/local.mjs';
// Inject the same composition guard and the server-resolved context, never process readiness.
export function readLocal({guard,c,scope,query,employee,lease,clock,current}){
 return guard(c,async()=>{
  const epoch=c.authenticationLeaseEpoch,end=c.authenticationExpiresAt;
  const active=()=>{
   const now=clock(),live=lease();
   return current()===c&&c.authenticated===true&&live?.active===true&&
    Number.isSafeInteger(epoch)&&live.epoch===epoch&&epoch===c.authenticationLeaseEpoch&&
    Number.isSafeInteger(now)&&Number.isSafeInteger(end)&&end>now&&end===c.authenticationExpiresAt;
  };
  if(!active())throw Error('not-current');
  await employee();
  const view=await localStatus(scope,query,active);
  await employee();
  if(!active())throw Error('not-current');
  return view;
 });
}
