import {readBoundedVendorJson} from '../../候选只读副本/bounded-vendor-json.mjs'
export async function summarizeRead(response,signal){
 const r=await readBoundedVendorJson(response,{signal,maxBytes:65536})
 if(r?.method!=='apartmentReadCardNo'||r.resultCode!==0)throw Error('read-unconfirmed')
 const d=r.data
 if(typeof d?.cardNo!=='string'||!/^[0-9a-f]{1,64}$/i.test(d.cardNo))throw Error('invalid-card-format')
 if(Object.hasOwn(d,'cardType')&&d.cardType!==3)throw Error('unexpected-card-type')
 if(Array.isArray(d.list)&&d.list.length>64)throw Error('inspection-limit')
 if(Object.hasOwn(d,'list')&&(!Array.isArray(d.list)||d.list.some(x=>!x||typeof x!=='object'||Array.isArray(x))))throw Error('invalid-entry-structure')
 return Object.freeze({readConfirmed:true,cardTypeState:d.cardType===3?"guest":"absent",entries:d.list?.length??null,blankVerified:false,writeAuthorized:false})
}
