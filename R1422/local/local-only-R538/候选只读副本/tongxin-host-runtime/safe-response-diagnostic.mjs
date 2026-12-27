// Diagnostics only: this output must never authorize a device, card, or write.
const methods=new Set(['apartmentLogin','apartmentRoomList','apartmentLockList','apartmentReadCardNo','apartmentHasBindCredit','apartmentBindingCredit','apartmentAddOffLineCardKey']);
const field=(o,k)=>{try{if(!o||typeof o!=='object'||Array.isArray(o))return undefined;const d=Object.getOwnPropertyDescriptor(o,k);return d&&Object.hasOwn(d,'value')?d.value:undefined;}catch{return undefined;}};
const nonempty=v=>typeof v==='string'&&v.trim().length>0;

export function extractSafeResponseDiagnostic(input){
 const httpStatus=field(input,'httpStatus'),response=field(input,'response');
 const rawMethod=field(response,'method');
 const responseMethod=methods.has(rawMethod)?rawMethod:null;
 const code=field(response,'resultCode');
 const result={httpStatus:Number.isInteger(httpStatus)&&httpStatus>=100&&httpStatus<=599?httpStatus:null,resultCode:Number.isSafeInteger(code)?code:null,responseMethod,responseMethodCategory:responseMethod?'known-method':'unexpected-method',rawPayloadOmitted:true,diagnosticOnly:true,authorizationEvidence:false};
 // Device presence is diagnostic, never the underlying identifiers themselves.
 // Do not inspect unrelated data even when it happens to contain these names.
 if(responseMethod==='apartmentHasBindCredit'||responseMethod==='apartmentBindingCredit'){
  const data=field(response,'data'),state=field(data,'state');
  result.device={state:state===3||state===4?state:null,cardDispenserIdPresent:nonempty(field(data,'cardDispenserId')),deviceSeqPresent:nonempty(field(data,'deviceSeq')),deviceMacPresent:nonempty(field(data,'deviceMac'))};
 }
 if(responseMethod==='apartmentReadCardNo'){
  const data=field(response,'data'),type=field(data,'cardType');
  const own=data&&typeof data==='object'&&!Array.isArray(data)?Object.getOwnPropertyDescriptor(data,'cardType'):undefined;
  result.cardTypeDiagnostic={present:!!own,valueType:type===null?'null':typeof type,integer:Number.isSafeInteger(type),knownNumericType:[1,3,34,35,38].includes(type)?type:null,numericStringType:typeof type==='string'&&['1','3','34','35','38'].includes(type)?Number(type):null};
 }
 return result;
}
