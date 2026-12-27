/* 数据库模式的真实前台事件查询；在基础登录与房态脚本之后加载。 */
function showDatabaseEvents(items){
 const labels={checkin:'入住登记',checkout:'业务退房',clean:'清洁完成',renew:'续住登记',change_room:'业务换房'};
 /* 计数只做「这批已取回记录」的聚合，不当成统计报表：
    把 200 条窗口里的占比画成饼图，等于让人以为那是全量经营数据。 */
 const 计数=Object.keys(labels).map(k=>[k,items.filter(i=>i.action===k).length]);
 const 计行=计数.map(([k,n])=>'<span style="display:inline-block;margin:0 14px 4px 0;font-size:12px">'+esc(labels[k])+' <b>'+n+'</b></span>').join('');
 $('connected-title').textContent='查询与报表';$('breadcrumb').textContent='查询与报表';
 $('connected-body').innerHTML='<section class="surface" style="padding:24px"><h2>前台业务记录</h2>'
  +'<p>来源：原业务接口返回的最近操作记录。仅显示当前账号获准房间的最近200条业务记录窗口，并非全量记录；不代表发卡或门锁操作结果。</p>'
  +'<p id="ev-scope" style="background:#fff6e5;border:1px solid #f0d9a8;border-radius:6px;padding:9px 11px;font-size:12px;color:#6b4c00;margin:0 0 12px">'
  +'<b>这不是采集报表</b>：只覆盖前台业务登记（入住 / 续住 / 换房 / 退房 / 清洁），'
  +'<b>不含</b>卡读写结果、门锁开关事件、电量或在线率。这些数据本项目从未采集，页面不会用估算值把它补成一张「完整的报表」。</p>'
  +'<p id="ev-count" style="font-size:12px;color:#5d6a60;margin:0 0 10px">本次取回 '+items.length+' 条：'+计行+'</p>'
  +'<div class="bulk-tools"><label>房号<input id="db-event-room" placeholder="输入房号"></label><label>办理事项<select id="db-event-action"><option value="">全部</option><option value="clean">清洁完成</option><option value="checkin">入住登记</option><option value="renew">续住登记</option><option value="change_room">业务换房</option><option value="checkout">业务退房</option></select></label><button class="button secondary" id="db-event-refresh">刷新记录</button></div><p id="ev-stale" role="alert" class="dialog-note" style="color:#b00020;font-weight:600"></p><div id="db-event-table"></div></section>';
 const helpButton=document.createElement('button');helpButton.className='button secondary';helpButton.id='ev-ai';helpButton.textContent='AI';helpButton.setAttribute('aria-label','业务记录查询AI帮助');$('db-event-refresh').after(helpButton);
 /* 报表页的规则（含「这不是采集报表」）只在知识条目里写一份。 */
 helpButton.onclick=()=>{打开指导('查询与报表','reports','business-ok-card-pending');};
 const render=()=>{
  const room=$('db-event-room').value.trim(),action=$('db-event-action').value;
  const visible=items.filter(item=>(!room||item.roomNo.includes(room))&&(!action||item.action===action));
  $('db-event-table').innerHTML='<table class="staff-table"><thead><tr><th>房号</th><th>办理事项</th><th>办理时间（北京时间）</th></tr></thead><tbody>'+visible.map(item=>'<tr><td>'+esc(item.roomNo)+'</td><td>'+esc(labels[item.action]||'未识别事项')+'</td><td>'+esc(new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'medium'}).format(new Date(item.occurredAt)))+'</td></tr>').join('')+'</tbody></table>'+(visible.length?'':'<p>最近200条获准记录中没有匹配事项。</p>');
 };
 $('db-event-room').oninput=render;$('db-event-action').onchange=render;$('db-event-refresh').onclick=loadDatabaseEvents;render();
}
async function openRoomBusinessEvents(roomId){
 const identity=auth,body=$('connected-body'),anchor=body?.firstElementChild,status=$('connected-status');
 const target=rows.filter(room=>room.roomId===roomId);
 if(!identity||busy||!body?.isConnected||!status||!Number.isSafeInteger(roomId)||roomId<=0||target.length!==1)return;
 const roomNo=target[0].roomNo,owner=Object.freeze({kind:'room-business-events-read'});busy=owner;
 const current=()=>auth===identity&&$('connected-body')===body&&body.isConnected&&body.firstElementChild===anchor&&$('connected-status')===status;
 status.textContent='正在只读查询本房间的业务记录…';
 try{
  const result=await api('/api/hotels/'+identity.hotelId+'/frontdesk/events');
  if(busy!==owner||!current())return;
  if(!result||!Array.isArray(result.items)||result.items.some(item=>!item||!Number.isSafeInteger(item.roomId)||item.roomId<=0||typeof item.roomNo!=='string'||!item.roomNo.trim()||!['clean','checkin','checkout','renew','change_room'].includes(item.action)||typeof item.occurredAt!=='string'||!Number.isFinite(Date.parse(item.occurredAt))))throw Error('room-event-identity-unavailable');
  const scoped=result.items.filter(item=>item.roomId===roomId);
  if(scoped.some(item=>item.roomNo!==roomNo))throw Error('room-event-name-changed-refresh-ledger');
  showDatabaseEvents(scoped);标记导航('reports');
  $('ev-count').innerHTML=$('ev-count').innerHTML.replace('本次取回 ','本房窗口内 ');
  $('ev-scope').textContent='当前仅显示房间 '+roomNo+'（房间ID '+roomId+'）在本次获准最近200条记录窗口中的业务记录。窗口由全部获准房间共享，不是本房全部历史；没有记录不代表从未办理。卡务和设备结果不在本查询范围。';
  $('db-event-room').value=roomNo;$('db-event-room').readOnly=true;
  $('db-event-refresh').onclick=()=>openRoomBusinessEvents(roomId);
  const all=document.createElement('button');all.type='button';all.className='button secondary';all.textContent='查看全部获准记录';all.onclick=loadDatabaseEvents;$('db-event-refresh').after(all);
  status.textContent='已按房间ID精确筛选 '+scoped.length+' 条本窗口业务记录；只读，未重复办理。';
 }catch(error){if(busy===owner&&current())status.textContent='未取得包含可信房间ID的业务记录，请核对版本或稍后只读重试；没有按房号混查，也未重复办理。';}
 finally{if(busy===owner)busy=false;}
}
async function loadDatabaseEvents(){
 const identity=auth,body=$('connected-body'),anchor=body?.firstElementChild,status=$('connected-status');
 if(!identity||busy||!body||!status)return;
 const sequence=(loadDatabaseEvents.sequence||0)+1;loadDatabaseEvents.sequence=sequence;
 const current=()=>auth===identity&&$('connected-body')===body&&body.isConnected&&body.firstElementChild===anchor&&$('connected-status')===status&&loadDatabaseEvents.sequence===sequence;
 const owner=Object.freeze({kind:'business-events-read'});busy=owner;
 try{
  const result=await api('/api/hotels/'+identity.hotelId+'/frontdesk/events');
  if(!current())return;
  if(!result||!Array.isArray(result.items)||result.items.some(item=>!item||typeof item.roomNo!=='string'||!item.roomNo.trim()||!['clean','checkin','checkout','renew','change_room'].includes(item.action)||typeof item.occurredAt!=='string'||!Number.isFinite(Date.parse(item.occurredAt))))throw Error('业务记录响应不完整，未更新显示。');
  showDatabaseEvents(result.items);status.textContent='业务记录来自原业务台账；只读查询，不重复办理。';
 }catch(error){
  if(!current())return;
  const stale=document.getElementById('ev-stale');
  if(stale)stale.textContent='刷新失败。当前显示上次读取的记录，可能不是最新，请稍后点“刷新记录”重试。';
  else{
   body.innerHTML='<section class="surface" style="padding:24px"><h2>业务记录加载失败</h2><p role="alert">未取得有效记录，请核对当前会话与原查询权限后只读重试。</p><button class="button secondary" id="ev-retry">只读重试</button></section>';
   $('ev-retry').onclick=loadDatabaseEvents;$('connected-title').textContent='查询与报表';$('breadcrumb').textContent='查询与报表';
  }
  status.textContent='业务记录读取失败，未重复办理业务；无结果不代表没有记录。';
 }finally{if(busy===owner)busy=false;}
}

document.querySelector('[data-connected-page="reports"]').addEventListener('click',e=>{if(!auth)return;e.stopImmediatePropagation();void loadDatabaseEvents();},true);
