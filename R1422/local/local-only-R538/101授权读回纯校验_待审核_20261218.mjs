import {createHash} from 'node:crypto';import {types} from 'node:util';
const fail=()=>{throw Error('authorization-readback-unverified-no-retry-write-or-release')};
const object=x=>{if(!x||types.isProxy(x)||Object.getPrototypeOf(x)!==Object.prototype)fail();return Object.getOwnPropertyDescriptors(x)};
const value=(ds,k,optional=false)=>{const d=ds[k];if(!d){if(optional)return undefined;fail()}if(!Object.hasOwn(d,'value'))fail();return d.value};
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x);
const text=x=>typeof x==='string'&&x.length>0&&x.length<=256&&!/[\u0000-\u001f\u007f-\u009f]/u.test(x);
const uid=x=>{if(typeof x!=='string'||!/^[0-9a-f]{1,64}$/i.test(x))fail();return x.toUpperCase()};
// Pure comparator only: neither expected nor raw acquire trusted provenance here.
// The future host must construct expected from its private original-op capability,
// and brand the fresh actual readback; this export never authorizes SQL release.
export function verify101AuthorizationReadback(raw,heldExpected){
 const ed=object(heldExpected),allowed=['hotelId','roomId','roomNo','operationId','claimToken','readRef','readbackRef','expectedCardNo','vendorRoomId','beginTime','endTime','acceptedKeyId'];
 if(Reflect.ownKeys(ed).some(k=>typeof k!=='string'||!allowed.includes(k)))fail();
 const e=Object.fromEntries(allowed.map(k=>[k,value(ed,k,k==='acceptedKeyId')]));
 if(!['hotelId','roomId'].every(k=>Number.isSafeInteger(e[k])&&e[k]>0)||e.roomNo!=='101'||!['operationId','claimToken','readRef','readbackRef'].every(k=>uuid(e[k]))||e.readbackRef.toLowerCase()===e.readRef.toLowerCase()||!text(e.vendorRoomId)||!Number.isSafeInteger(e.beginTime)||e.beginTime<0||!Number.isSafeInteger(e.endTime)||e.endTime<=e.beginTime||e.acceptedKeyId!==undefined&&!text(e.acceptedKeyId))fail();
 const expectedUID=uid(e.expectedCardNo),r=object(raw);if(value(r,'method')!=='apartmentReadCardNo'||value(r,'resultCode')!==0)fail();
 const data=object(value(r,'data'));if(value(data,'cardType')!==3||uid(value(data,'cardNo'))!==expectedUID)fail();
 const list=value(data,'list');if(!Array.isArray(list)||types.isProxy(list))fail();const ld=Object.getOwnPropertyDescriptors(list);
 if(Reflect.ownKeys(ld).length!==2||!Object.hasOwn(ld,'0')||value(ld,'length')!==1)fail();
 const row=object(value(ld,'0'));
 if(value(row,'roomId')!==e.vendorRoomId||value(row,'authorMode')!==1||value(row,'beginTime')!==e.beginTime||value(row,'endTime')!==e.endTime)fail();
 const keyId=value(row,'keyId',true),keyAddMode=value(row,'keyAddMode',true);
 if(keyId!==undefined&&!text(keyId)||keyAddMode!==undefined&&keyAddMode!==3||e.acceptedKeyId!==undefined&&keyId!==undefined&&keyId!==e.acceptedKeyId)fail();
 const normalized={method:'apartmentReadCardNo',resultCode:0,cardType:3,cardNo:expectedUID,roomId:e.vendorRoomId,authorMode:1,beginTime:e.beginTime,endTime:e.endTime,keyId:keyId??null,keyAddMode:keyAddMode??null};
 return Object.freeze({operationId:e.operationId,claimToken:e.claimToken,readRef:e.readRef,readbackRef:e.readbackRef,hotelId:e.hotelId,roomId:e.roomId,roomNo:'101',state:'authorization-readback-matches',authorizationMatched:true,matchedAuthorizationCount:1,beginTime:e.beginTime,endTime:e.endTime,keyIdMatched:e.acceptedKeyId!==undefined&&keyId!==undefined,offlineModeVerified:keyAddMode===3,readbackDigest:createHash('sha256').update(JSON.stringify(normalized)).digest('hex'),physicalDoorOpenedVerified:false,provenanceVerified:false,automaticRetry:false,writeAuthorized:false,releaseAuthorized:false});
}
