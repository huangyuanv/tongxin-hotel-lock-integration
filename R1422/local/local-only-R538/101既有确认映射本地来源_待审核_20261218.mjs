import {AuditRepository} from './候选只读副本/app/src/repositories/auditRepository.ts';
import {authorizeRoomPolicyEvidence} from './候选只读副本/room-policy-evidence-authorizer.mjs';
import {randomUUID} from 'node:crypto';
// Reuses the user's prior 101 physical confirmation; live account service must
// revalidate this exact vendor room and lock before any card session can exist.
const physical101=Object.freeze({roomNo:'101',vendorRoomId:'/w/YqvcTg7Q=',lockMac:'6696202809ff',confirmationRef:'user-confirmed-101-door-and-20261217-card-authorization-readback'});
export function createConfirmed101LocalMappingSource({hotelId,roomId,localIssuerId,runTransaction,assertEmployeeLease,allowLocalRecordCreation=false,clock=Date.now}={}){
 if(![hotelId,roomId,localIssuerId].every(x=>Number.isSafeInteger(x)&&x>0)||typeof runTransaction!=='function'||typeof assertEmployeeLease!=='function')throw Error('explicit-local-mapping-configuration-required');
 return async i=>{
  if(i.hotelId!==hotelId||i.roomId!==roomId||i.localIssuerId!==localIssuerId)throw Error('configured-101-only');
  let authGuard=()=>{};
  return runTransaction(async db=>{
   const auth=await authorizeRoomPolicyEvidence(db,i,clock);authGuard=auth.assertCurrent;
   const rows=await db.query(`SELECT r.room_no,ir.vendor_issuer_id,ir.device_seq,ir.vendor_tenant_ref,ir.revision FROM dbo.room r WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.tongxin_hotel_issuer_registry ir WITH(UPDLOCK,HOLDLOCK) ON ir.hotel_id=r.hotel_id AND ir.local_issuer_id=@localIssuerId
    JOIN dbo.device issuer WITH(UPDLOCK,HOLDLOCK) ON issuer.hotel_id=ir.hotel_id AND issuer.device_id=ir.local_issuer_id AND issuer.room_id IS NULL
    WHERE r.hotel_id=@hotelId AND r.room_id=@roomId AND r.room_status=N'normal';`,i);
   if(rows.length!==1||rows[0].room_no!=='101'||typeof rows[0].vendor_tenant_ref!=='string'||!rows[0].vendor_tenant_ref.startsWith('local-manufacturer-account-sha256:'))throw Error('existing-local-account-issuer-required');
   const ir=rows[0];const v=ir.revision;if(!Number.isSafeInteger(Number(v))||Number(v)<1||!(typeof v==='number'||typeof v==='string'&&String(Number(v))===v))throw Error('invalid-registry-revision');let devices=await db.query('SELECT device_id,device_no FROM dbo.device WITH(UPDLOCK,HOLDLOCK) WHERE hotel_id=@hotelId AND room_id=@roomId;',i);
   if(devices.length===0){
    if(allowLocalRecordCreation!==true)throw Error('confirmed-local-lock-record-missing');
    devices=await db.query('INSERT dbo.device(hotel_id,device_no,room_id) OUTPUT inserted.device_id,inserted.device_no VALUES(@hotelId,@lockMac,@roomId);',{...i,lockMac:physical101.lockMac});
    await new AuditRepository(db).write({hotelId,actorCredentialId:i.actorId,actorStaffNo:auth.staffNo,actorProviderId:auth.providerId,action:'room.confirmed_mapping_reuse',targetType:'room',targetId:String(roomId),requestId:randomUUID(),result:'success',errorReason:null,clientIp:null,detail:{confirmationRef:physical101.confirmationRef,vendorRoomId:physical101.vendorRoomId,lockMac:physical101.lockMac,physicalDoorRetested:false,manufacturerBindingChanged:false}});
   }
   if(devices.length!==1||devices[0].device_no!==physical101.lockMac||!Number.isSafeInteger(Number(devices[0].device_id)))throw Error('existing-room-lock-conflicts-no-overwrite');
   for(const raw of [devices[0].device_id,ir.revision]){
 const n=Number(raw)
 if(!Number.isSafeInteger(n)||n<1||!(typeof raw==='number'||typeof raw==='string'&&raw===String(n)))throw Error('mapping-version-or-device-invalid')
 }
 return Object.freeze({hotelId,roomId,localIssuerId,localDeviceId:Number(devices[0].device_id),roomNo:'101',vendorRoomId:physical101.vendorRoomId,lockMac:physical101.lockMac,vendorIssuerId:ir.vendor_issuer_id,deviceSeq:ir.device_seq,revision:Number(ir.revision)});
  },()=>{assertEmployeeLease(i);authGuard()});
 };
}
