import {sources69} from '../R52-BC/bind51/sources69.mjs';
import {registeredRead} from './R70/port.mjs';
import {accountDiagnostic} from './R69/candidate/account.mjs';


// Read-only diagnostic for an existing authenticated host. No automatic login.
export function makeDiagnostic(host){
 const snapshots=new WeakMap();
 const source=sources69({...host,diagnosticOnly:true});
 const sources={...source,async snapshot(c,s,signal){
   const x=await source.snapshot(c,s,signal);
   snapshots.set(s,x);
   return x;
 }};
 const read=registeredRead({...host,sources});
 const issuerDiagnostic=accountDiagnostic(host.hotelId,{
   authorize:(s,o)=>host.authorize(s,o),
   inspect:(s,o)=>host.inspect(s,o).then(v=>v==='valid'?'valid':'unknown'),
   readBinding:read,
   readLocal(s){
    const x=snapshots.get(s);
    snapshots.delete(s);
    if(!x)throw Error('registration-unconfirmed');
    return {vendorIssuerId:x.vendorIssuerId,deviceSeq:x.deviceSeq};
   }
 });
 return issuerDiagnostic;
}

