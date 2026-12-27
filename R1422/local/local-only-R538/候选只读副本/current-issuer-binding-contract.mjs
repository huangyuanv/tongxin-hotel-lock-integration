// Official apartmentHasBindCredit V1.2; no binding/unbinding or device transport.
export function currentIssuerBindingRequest(){return Object.freeze({family:'apartment',method:'apartmentHasBindCredit',contentVersion:'1.2',readOnly:true,data:Object.freeze({})});}
export function currentIssuerBindingResponse(response){
 if(!response||response.method!=='apartmentHasBindCredit')throw Error('issuer-binding-response-method-unconfirmed');
 if(!Number.isSafeInteger(response.resultCode)||response.resultCode!==0)throw Error('issuer-binding-query-rejected');
 const d=response.data;
 if(d===null||d===undefined||(typeof d==='object'&&!Array.isArray(d)&&Object.keys(d).length===0))return Object.freeze({bound:false,connectionVerified:false});
 if(typeof d!=='object'||Array.isArray(d)||typeof d.cardDispenserId!=='string'||!d.cardDispenserId.trim())throw Error('issuer-binding-identity-unconfirmed');
 const optionalString=k=>{if(d[k]===undefined||d[k]===null)return null;if(typeof d[k]!=='string'||d[k].length>256)throw Error('issuer-binding-field-invalid');return d[k];};
 const state=d.state===3?'cloud-online':d.state===4?'cloud-offline':'unknown';
 if(d.state!==undefined&&d.state!==null&&!Number.isSafeInteger(d.state))throw Error('issuer-binding-field-invalid');
 return Object.freeze({bound:true,vendorIssuerId:d.cardDispenserId,deviceSeq:optionalString('deviceSeq'),deviceName:optionalString('deviceName'),hardwareVersion:optionalString('hardwareVersion'),softwareVersion:optionalString('softwareVersion'),cloudState:state,fingerprintSupport:d.fingerPrint===1||d.fingerPrint===2?'supported':d.fingerPrint===0||d.fingerPrint===undefined||d.fingerPrint===null?'unsupported':'unknown',connectionVerified:false});
}
