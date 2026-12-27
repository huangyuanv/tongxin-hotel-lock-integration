// Internal status only. Caller supplies a scoped read-only employee-authorized transaction.
const statement = `SELECT TOP (2) r.room_no, ir.revision,
 CASE WHEN ir.vendor_issuer_id IS NOT NULL AND ir.device_seq IS NOT NULL
 AND ir.vendor_tenant_ref LIKE N'local-manufacturer-account-sha256:%' THEN 1 ELSE 0 END AS populated
 FROM dbo.room r JOIN dbo.tongxin_hotel_issuer_registry ir
 ON ir.hotel_id=r.hotel_id AND ir.local_issuer_id=@localIssuerId
 JOIN dbo.device issuer ON issuer.hotel_id=ir.hotel_id AND issuer.device_id=ir.local_issuer_id
 AND issuer.room_id IS NULL WHERE r.hotel_id=@hotelId AND r.room_id=@roomId AND r.room_status=N'normal'`;
export async function localStatus(scope,query,assertCurrent){
 const {hotelId,roomId,localIssuerId}=scope;
 if(![hotelId,roomId,localIssuerId].every(x=>Number.isSafeInteger(x)&&x>0))throw Error('invalid-scope');
 const params=Object.freeze({hotelId,roomId,localIssuerId});
 const check=()=>{if(assertCurrent(params)!==true)throw Error('scope-not-current')};
 check();
 const rows=await query(statement,params);
 check();
 if(!Array.isArray(rows)||rows.length>1)throw Error('ambiguous-local-status');
 if(rows.length&&(rows[0]?.room_no!=='101'||rows[0].populated!==1))throw Error('incomplete-local-status');
 return Object.freeze({localMatch:rows.length===1,cloudStateAtObservation:'unknown',registrationAuthorized:false,executionEnabled:false,automaticRetry:false});
}
