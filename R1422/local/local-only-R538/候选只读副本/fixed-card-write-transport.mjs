import {request as nativeRequest} from 'node:https';
// Explicit server-private transport only. It neither authorizes nor starts a card action.
// The reviewed SQL/card gate must remain the only caller; authentication stays in that gate.
export function createFixedCardWriteTransport({enabled=false,requestImpl=nativeRequest}={}){
 if(enabled!==true||typeof requestImpl!=='function')throw Error('card-write-transport-disabled');
 let closed=false;const requests=new Set();
 const deny=()=>Error('fixed-card-write-transport-required');
 const exact=(o,keys)=>{if(!o||Object.getPrototypeOf(o)!==Object.prototype)throw deny();const ds=Object.getOwnPropertyDescriptors(o);if(Reflect.ownKeys(ds).length!==keys.length||keys.some(k=>!ds[k]||!Object.hasOwn(ds[k],'value')))throw deny();return Object.fromEntries(keys.map(k=>[k,ds[k].value]));};
 return Object.freeze({
  request(options,callback){
   if(closed||typeof callback!=='function')throw deny();
   const o=exact(options,['protocol','hostname','port','path','method','rejectUnauthorized','headers']);
   const h=exact(o.headers,['Content-Type','Content-Version','Content-Length']);
   if(o.protocol!=='https:'||o.hostname!=='fixture.invalid'||o.port!==443||o.path!=='/'||o.method!=='POST'||o.rejectUnauthorized!==true||h['Content-Type']!=='text/json;charset=utf-8'||h['Content-Version']!=='1.3'||!Number.isSafeInteger(h['Content-Length'])||h['Content-Length']<1||h['Content-Length']>65536)throw deny();
   // Copy only known data properties. No custom agent, lookup, redirect, socket or TLS override.
   const req=requestImpl({...o,headers:{...h}},callback);
   requests.add(req);req.once('close',()=>requests.delete(req));
   if(closed){req.destroy();throw deny();}
   return req; // Original executor owns end(body), bounded response and no-retry semantics.
  },
  close(){if(closed)return;closed=true;for(const r of requests)r.destroy();requests.clear();}
 });
}