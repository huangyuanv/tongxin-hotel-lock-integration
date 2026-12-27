// Server-private adapter. Sources must be assembled explicitly; no browser values or defaults.
const deny=()=>Error('room-policy-preparation-unavailable');
const capture=(o,keys)=>{try{const d=Object.getOwnPropertyDescriptors(o);if(Object.getPrototypeOf(o)!==Object.prototype||Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!d[k]||!Object.hasOwn(d[k],'value')))throw deny();return Object.freeze(Object.fromEntries(keys.map(k=>[k,d[k].value])));}catch{throw deny();}};
export function createRoomPolicyPreparationPort(options){
 const o=capture(options,['enabled','prepareEvidence','confirmEvidence','resolveTrustedEvidence','resolveIssuerSelection','clock']);
 if(o.enabled!==true||['prepareEvidence','confirmEvidence','resolveTrustedEvidence','resolveIssuerSelection','clock'].some(k=>typeof o[k]!=='function'))throw deny();
 const pending=new WeakMap();let closed=false,last=0;
 const now=()=>{const t=o.clock();if(closed||!Number.isSafeInteger(t)||t<=0||t<last)throw deny();last=t;return t;};
 return Object.freeze({
  close(){closed=true;},
  async prepare(raw){
   const i=capture(raw,['hotelId','roomId','actorId','sessionId','operationId','mode']);now();
   if(i.mode!=='PREPARE_ONLY')throw deny();
   if(!['hotelId','roomId','actorId','sessionId'].every(k=>Number.isSafeInteger(i[k])&&i[k]>0)||typeof i.operationId!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(i.operationId))throw deny();
   const {mode, ...operationIdentity}=i;
   const selection=capture(await o.resolveIssuerSelection(Object.freeze(operationIdentity)),['localIssuerId','currentPrivateBinding']);now();
   if(!Number.isSafeInteger(selection.localIssuerId)||selection.localIssuerId<=0||typeof selection.currentPrivateBinding!=='function')throw deny();
   const identity=Object.freeze({...operationIdentity,localIssuerId:selection.localIssuerId});
   const prepared=await o.prepareEvidence(identity);const at=now();
   if(!prepared||!prepared.handle||!Number.isSafeInteger(prepared.localDeviceId)||prepared.localDeviceId<=0||!Number.isSafeInteger(prepared.expiresAt)||prepared.expiresAt<=at)throw deny();
   const handle=Object.freeze({}),expiresAt=Math.min(at+120000,prepared.expiresAt);
   pending.set(handle,{identity,inner:prepared.handle,expiresAt});return Object.freeze({mode:'PREPARE_ONLY',handle,expiresAt,localDeviceId:prepared.localDeviceId,localIssuerId:identity.localIssuerId});
  },
  async confirm(handle,confirmation){
   const p=pending.get(handle);pending.delete(handle);
   if(!p||confirmation!=='CONFIRM_ROOM_LOCK_AND_SINGLE_GUEST_POLICY'||p.expiresAt<=now())throw deny();
   await o.confirmEvidence(p.inner,confirmation);if(p.expiresAt<=now())throw deny();
   // A returned saved/confirmed boolean is insufficient: require the persisted service resolver.
   const e=await o.resolveTrustedEvidence(p.identity);const at=now();
   if(!e||Object.keys(p.identity).some(k=>e[k]!==p.identity[k])||!Number.isSafeInteger(e.expiresAt)||e.expiresAt<=at||p.expiresAt<=at)throw deny();
   // The original host SQL source still locks and revalidates policy, binding and tenant.
  }
 });
}
