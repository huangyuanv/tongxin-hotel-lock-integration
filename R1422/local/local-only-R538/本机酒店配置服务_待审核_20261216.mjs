import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {createTongxinQueryService} from './候选只读副本/query-service.mjs';
export function createOriginalProductServer({catalog,port=41921,now,readonlyRunner,businessHandler=null,loginHotelCode=null,manufacturerInputProvided=false,businessReadiness=()=>({ready:false,reason:'business-runtime-not-configured'})}) {
 const query=createTongxinQueryService({catalog,now,readonlyRunner});
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  const send=(code,data,type='application/json')=>{res.writeHead(code,{'Content-Type':type+'; charset=utf-8'});res.end(req.method==='HEAD'?undefined:typeof data==='string'?data:JSON.stringify(data));};
  if(req.headers.host!==`127.0.0.1:${server.address()?.port}`)return send(403,{error:'local-host-required'});
  if(req.url?.startsWith('/api/auth/')||req.url?.startsWith('/api/hotels/')){
   if(!businessHandler)return send(503,{error:'business-runtime-not-ready',automaticRetry:false});
   try{return await businessHandler(req,res);}catch{return send(503,{error:'business-service-unavailable',automaticRetry:false});}
  }
  if(req.method!=='GET'&&req.method!=='HEAD')return send(405,{error:'read-only-integration'});
  try{
   if(req.url==='/api/tongxin/rooms')return send(200,await query.listRooms());
   if(req.url==='/api/product/readiness'){
    // The actual outer route can only narrow what the inner service advertises.
    const state=businessReadiness(),limit=businessHandler?.frontdeskLimit;
    if(!businessHandler)return send(200,{...state,frontdeskMode:'unavailable'});
    if(limit==='query-only'||limit==='preview-only'){
     const mode=state?.frontdeskMode;
     const blocked=mode!==undefined&&!['business','preview-only','query-only'].includes(mode);
     return send(200,{...state,frontdeskMode:blocked?'unavailable':mode==='query-only'?mode:limit});
    }
    return send(200,state);
   }
   if(req.url==='/healthz')return send(200,{edition:'original-product-tongxin',writesEnabled:false});
   const files={'/':'index.html','/business':'index.html','/style.css':'style.css','/tongxin-product.js':'tongxin-product.js','/software-connection.js':'software-connection.js','/software-records.js':'software-records.js','/software-room-directory.js':'software-room-directory.js','/software-guide.js':'software-guide.js','/product-login.js':'product-login.js','/software-management-navigation.js':'software-management-navigation.js'};
   const file=files[req.url];if(!file)return send(404,{error:'not-connected'});
   let body=await readFile(new URL('./候选只读副本/web/'+file,import.meta.url),'utf8');
   if(file==='product-login.js'&&loginHotelCode!==null){if(typeof loginHotelCode!=='string'||!/^[-A-Za-z0-9_]{1,80}$/.test(loginHotelCode))throw Error('invalid-configured-hotel-code');body=body.replaceAll('YUANWEI_LOCAL_20261124',loginHotelCode);}
   if(file==='software-management-navigation.js'&&manufacturerInputProvided===true)body=body.replace('请切换到本软件前台黑窗口，按提示在本机输入账号密码。','正在使用本次已提供的临时账号登录，无需另外输入。');
   if(file==='index.html')body=body.replace('<script src="/app.js" defer></script>',(req.url==='/'||req.url==='/business')?['software-connection.js','software-records.js','software-room-directory.js','software-guide.js','product-login.js','software-management-navigation.js'].map(name=>`<script src="/${name}" defer></script>`).join(''):'<script src="/tongxin-product.js" defer></script>');
   return send(200,body,file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':'text/html');
  }catch{return send(503,{error:'catalog-unavailable',retryAutomatically:false});}
 });
 return {server,query,listen:()=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>resolve(server.address()));}),close:()=>new Promise(resolve=>server.close(resolve))};
}


