import type {IncomingMessage,ServerResponse} from 'node:http';
/** Only existing local management-review queries are reusable across vendors.
 * TT capability/parameter/preview contracts and all device actions stay closed. */
export function withTongxinRouteBoundary(handler:(req:IncomingMessage,res:ServerResponse)=>Promise<void>){
 return async(req:IncomingMessage,res:ServerResponse)=>{
  const path=new URL(req.url||'/', 'http://local.invalid').pathname;
  const management=/\/manage-cards(?:\/|$)/.test(path),lost=/\/lost-card(?:\/|$)/.test(path);
  const query=req.method==='GET'&&/^\/api\/hotels\/[1-9][0-9]*\/manage-cards\/reviews(?:\/by-operation\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})?$/i.test(path);
  if(lost||(management&&!query)){
   res.writeHead(503,{'Content-Type':'application/json; charset=utf-8'});
   res.end(JSON.stringify({error:'tongxin_operation_not_supported',message:'此同欣功能尚未接入，未操作设备。'}));return;
  }
  // No authentication is supplied here: the original tenant/session/role checks still run.
  return handler(req,res);
 };
}
