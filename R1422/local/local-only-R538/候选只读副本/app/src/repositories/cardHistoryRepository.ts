import type {QueryExecutor} from '../db/executor.ts';
export type CardHistoryItem={operation?:'issue'|'renew'|'return';operationId:string;roomId:number;roomNo:string;startedAt:string;state:'verified'|'failed'|'needs_review'};
/** 仅本员工、本酒店的发卡记录；未找到最终审计时必须提示核查。 */
export async function readCardHistory(db:QueryExecutor,hotelId:number,actorId:number):Promise<CardHistoryItem[]>{
 const rows=await db.query<Record<string,unknown>>(`SELECT TOP (50) a.action AS operation_action,a.request_id,a.target_id,a.occurred_at,r.room_no,z.action AS final_action,CASE WHEN z.outcomes=1 AND z.events=z.targets AND z.first_target=a.target_id AND z.last_target=a.target_id THEN 1 ELSE 0 END AS coherent
 FROM dbo.audit_log a
 INNER JOIN dbo.room r ON r.hotel_id=a.hotel_id AND CONVERT(NVARCHAR(64),r.room_id)=a.target_id
 OUTER APPLY (SELECT MIN(f.action) AS action,COUNT(DISTINCT f.action) AS outcomes,COUNT_BIG(*) AS events,COUNT_BIG(f.target_id) AS targets,MIN(f.target_id) AS first_target,MAX(f.target_id) AS last_target FROM dbo.audit_log f WHERE f.hotel_id=a.hotel_id AND f.actor_credential_id=a.actor_credential_id
 AND f.request_id=a.request_id AND f.action IN (N'card.issue_verified',N'card.issue_failed',N'card.issue_needs_review',N'card.renew_verified',N'card.renew_failed',N'card.renew_needs_review',N'card.return_verified',N'card.return_failed',N'card.return_needs_review')) z
 WHERE a.hotel_id=@hotelId AND a.actor_credential_id=@actorId AND a.action IN (N'card.issue_started',N'card.renew_started',N'card.return_started')
 ORDER BY a.audit_id DESC;`,{hotelId,actorId});
 return rows.map(r=>({operation:r['operation_action']==='card.return_started'?'return':r['operation_action']==='card.renew_started'?'renew':'issue',operationId:String(r['request_id']),roomId:Number(r['target_id']),roomNo:String(r['room_no']),
 startedAt:new Date(String(r['occurred_at'])).toISOString(),state:r['coherent']!==1?'needs_review':['issue','renew','return'].some(op=>r.operation_action==='card.'+op+'_started'&&r.final_action==='card.'+op+'_verified')?'verified':['issue','renew','return'].some(op=>r.operation_action==='card.'+op+'_started'&&r.final_action==='card.'+op+'_failed')?'failed':'needs_review'}));
}
