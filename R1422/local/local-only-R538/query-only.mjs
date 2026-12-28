export function queryOnly(hotelId,handler){
 if(!Number.isSafeInteger(hotelId)||hotelId<1||typeof handler!=='function')throw Error('invalid-query-scope')
 const prefix='/api/hotels/'+hotelId+'/'
 const routes=new Set(['POST '+prefix+'room-card/inspect-once','GET /healthz','GET /api/auth/me','POST /api/auth/login','POST /api/auth/logout','GET '+prefix+'frontdesk/rooms','GET '+prefix+'current-issuer-binding','POST '+prefix+'issuer-diagnostic',...['scope','login','status'].map(s=>'POST '+prefix+'existing-issuer-confirmation/'+s)])
 const serve=function(req,res,...rest){
  if(routes.has(req.method+' '+req.url))return handler.call(this,req,res,...rest)
  res.writeHead(403,{'content-type':'application/json','cache-control':'no-store'})
  res.end(JSON.stringify({error:'query_only_route_disabled'}))
 }
 return Object.defineProperty(serve,'frontdeskLimit',{value:'query-only'})
}
