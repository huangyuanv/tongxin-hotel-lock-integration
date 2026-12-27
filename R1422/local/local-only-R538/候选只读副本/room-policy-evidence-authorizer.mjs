import {RoleTemplateRepository} from './app/src/repositories/roleTemplateRepository.ts';
import {evaluatePermission} from './app/src/domain/permission.ts';
export async function authorizeRoomPolicyEvidence(db,i,clock){
 const rows=await db.query(`SELECT s.expires_at,s.provider_id,c.staff_no,c.role_template_id,sec.must_change,r.room_no FROM dbo.staff_session s WITH(UPDLOCK,HOLDLOCK)
 JOIN dbo.credential c WITH(UPDLOCK,HOLDLOCK) ON c.hotel_id=s.hotel_id AND c.credential_id=s.credential_id
 JOIN dbo.hotel h WITH(HOLDLOCK) ON h.hotel_id=s.hotel_id
 JOIN dbo.role_template t WITH(UPDLOCK,HOLDLOCK) ON t.hotel_id=c.hotel_id AND t.role_template_id=c.role_template_id
 JOIN dbo.room r WITH(UPDLOCK,HOLDLOCK) ON r.hotel_id=s.hotel_id AND r.room_id=@roomId AND r.room_status=N'normal'
 LEFT JOIN dbo.local_credential_secret sec WITH(HOLDLOCK) ON sec.hotel_id=c.hotel_id AND sec.credential_id=c.credential_id
 WHERE s.hotel_id=@hotelId AND s.session_id=@sessionId AND s.credential_id=@actorId AND s.revoked_at IS NULL AND c.status=N'active' AND h.status=N'active';`,i);
 if(rows.length!==1)throw Error('evidence-employee-denied');const a=rows[0],expiresAt=new Date(a.expires_at).getTime();
 if(!Number.isSafeInteger(expiresAt)||expiresAt<=clock()||a.must_change!==false)throw Error('evidence-employee-denied');
 const pair=await new RoleTemplateRepository(db).getCredentialWithTemplate(i.hotelId,i.actorId);
 if(!pair||pair.credential.hotelId!==i.hotelId||pair.template.hotelId!==i.hotelId||pair.credential.credentialId!==i.actorId||pair.template.roleTemplateId!==Number(a.role_template_id)||pair.credential.roleTemplateId!==pair.template.roleTemplateId)throw Error('evidence-employee-denied');
 const assertCurrent=()=>{const at=clock();if(!Number.isSafeInteger(at)||at>=expiresAt)throw Error('evidence-employee-denied');
  for(const op of ['bind_device','issue_card']){const v=evaluatePermission({...pair,op,roomNo:a.room_no,at:new Date(at),utcOffsetMinutes:480});if(!v.allowed||v.needsApproval)throw Error('evidence-employee-denied');}
 };
 assertCurrent();return Object.freeze({staffNo:a.staff_no,providerId:a.provider_id,expiresAt,roomNo:a.room_no,assertCurrent});
}