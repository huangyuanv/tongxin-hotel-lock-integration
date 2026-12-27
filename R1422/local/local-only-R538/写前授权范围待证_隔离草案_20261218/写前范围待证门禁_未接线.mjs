import {types} from 'node:util';
const fail=()=>{throw Error('prewrite-scope-contract-unverified-no-send')};
function own(o,k){if(!o||types.isProxy(o)||![Object.prototype,null].includes(Object.getPrototypeOf(o)))throw Error('invalid-observation');const d=Object.getOwnPropertyDescriptor(o,k);if(!d)return{present:false};if(!Object.hasOwn(d,'value'))throw Error('invalid-observation');return{present:true,value:d.value}}
// Pure diagnostic projection only. No input, including [] or UI assertions, grants permission.
export function describeObservedPrewriteScope(raw){
 const data=own(raw,'data').value,list=own(data,'list'),type=own(data,'cardType');
 const method=own(raw,'method').value,result=own(raw,'resultCode').value;
 if(method!=='apartmentReadCardNo'||result!==0)throw Error('invalid-read-envelope');
 let state='authorization-list-missing';let count=null;
 if(list.present){if(!Array.isArray(list.value)||types.isProxy(list.value))throw Error('invalid-authorization-list');const ds=Object.getOwnPropertyDescriptors(list.value);const n=ds.length?.value;if(!Number.isSafeInteger(n)||n<0||n>64||Reflect.ownKeys(ds).length!==n+1)throw Error('invalid-authorization-list');for(let i=0;i<n;i++)if(!Object.hasOwn(ds[i]??{},'value'))throw Error('invalid-authorization-list');count=n;state=n===0?'explicit-empty-list-observed-completeness-unverified':'existing-authorization-entries-observed'}
 return Object.freeze({state,observedEntryCount:count,cardTypePresent:type.present,cardTypeIsGuestWhenPresent:type.present&&type.value===3,completeAuthorizationScopeVerified:false,physicalNewCardVerified:false,physicalBlankCardVerified:false,encryptedCardVerified:false,provenanceVerified:false,writeAuthorized:false,automaticRetry:false});
}
// Isolation draft: deliberately NO completeness-provider/enable switch. Current evidence cannot
// certify exhaustive scope, even when list:[] exists. A future reviewed implementation is required.
// Wrap server-private prepared object immediately before dispatch; never edits the original.
export function holdPreparedUntilScopeContractConfirmed(prepared){
 if(!prepared||types.isProxy(prepared)||![Object.prototype,null].includes(Object.getPrototypeOf(prepared)))throw Error('invalid-private-prepared');
 const ds=Object.getOwnPropertyDescriptors(prepared),dep=ds.dependencies;if(!dep||!Object.hasOwn(dep,'value'))throw Error('invalid-private-prepared');
 const dependencies=dep.value;if(!dependencies||types.isProxy(dependencies)||![Object.prototype,null].includes(Object.getPrototypeOf(dependencies)))throw Error('invalid-private-dependencies');
 const dd=Object.getOwnPropertyDescriptors(dependencies);if(Reflect.ownKeys(dd).some(k=>!Object.hasOwn(dd[k],'value')))throw Error('invalid-private-dependencies');
 // Do not spread/evaluate arbitrary accessors. Original request/preparePlan are never invoked.
 const copied={};for(const k of Reflect.ownKeys(ds)){if(!Object.hasOwn(ds[k],'value'))throw Error('invalid-private-prepared');copied[k]=ds[k].value}
 return Object.freeze({...copied,newEncryptedCard:false,legacyInternalPolicyRequested:ds.newEncryptedCard?.value===true,physicalNewCardVerified:false,completeAuthorizationScopeVerified:false,scopeDecision:'hold-until-reviewed-completeness-contract',automaticRetry:false,dependencies:Object.freeze({...Object.fromEntries(Reflect.ownKeys(dd).map(k=>[k,dd[k].value])),assertDispatch:fail,preparePlan:fail,request:fail})});
}
// Append-only in-memory diagnostic history, intentionally not a SQL authorization record.
// No card number, token or raw manufacturer reply is retained. New reads append; never replace.
export function createScopeHoldHistory(){const events=[];return Object.freeze({record(operationId,readRef,summary){if(typeof operationId!=='string'||typeof readRef!=='string'||summary?.writeAuthorized!==false)throw Error('diagnostic-only');const event=Object.freeze({operationId,readRef,state:String(summary.state),scopeDecision:'unverified-hold',writeAuthorized:false,automaticRetry:false,sequence:events.length+1});events.push(event);return event},snapshot(){return Object.freeze([...events])}})}
