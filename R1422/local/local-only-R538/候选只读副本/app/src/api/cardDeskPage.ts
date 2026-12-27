import {createHash} from 'node:crypto';
/** 无第三方资源；登录令牌只在页面内存，刷新即退出，不保存到浏览器存储。 */
const PAGE_TEMPLATE = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>通通房间卡工作台</title>
<style>body{font:16px system-ui;background:#f4f6f9;color:#172b43;margin:0}main{max-width:640px;margin:36px auto;padding:28px;background:white;border-radius:16px}label{display:block;margin:16px 0}input{display:block;padding:10px;margin-top:6px;box-sizing:border-box;width:100%;font:inherit}button{padding:12px 20px;margin:8px 8px 0 0;font:inherit;border:0;border-radius:6px;background:#1268da;color:white}button:disabled{opacity:.45}#status{white-space:pre-wrap;padding:16px;background:#eef4fb}small{color:#52657b}</style>
<main><h1>房间卡工作台</h1><p id="logoutNotice" role="alert" hidden></p><p><small>页面版本：__CARD_DESK_VERSION__</small> <button id="checkUpdate" type="button">检查更新</button></p><p id="versionStatus" role="status"></p><div id="updateNotice" hidden style="padding:14px;background:#fff3cd"><p>工作台已有新版本。请完成当前操作后刷新；刷新后需要重新登录。</p><button id="refreshPage" type="button">刷新到新版</button></div><small>本页包含查卡、退卡、续卡、挂失和管理卡操作；确认写卡或清卡会改变卡片权限。新发客人卡请到房态图办理。部分功能取决于本入口与账号权限。</small>
<form id="login"><h2>员工登录</h2><label>酒店编码<input name="hotelCode" required autocomplete="organization"></label><label>工号<input name="staffNo" required autocomplete="username"></label><label>密码<input name="password" type="password" required autocomplete="current-password"></label><button>登录</button></form>
<section id="desk" hidden><button id="logout">退出登录</button><h2>查卡</h2><button id="inspect" type="button">读取当前卡（不写卡）</button><p>查卡不需要填写房间和离店时间。</p><div id="inspection" hidden style="padding:14px;background:#eef4fb;overflow-wrap:anywhere"></div><h2>有卡退卡</h2><p>仅清除已收回卡片的酒店权限，不自动办理房间退房。</p><label>核对原房间<select id="returnRooms" style="display:block;width:100%;padding:12px;font:inherit"></select></label><button id="returnPreview" type="button">读取退卡预览（不清卡）</button><p id="returnStatus" role="status" aria-live="polite" hidden style="padding:14px;background:#eef4fb"></p><div id="returnConfirmation" hidden><p id="returnSummary"></p><label><input id="returnConsent" type="checkbox" style="display:inline;width:auto">已收回并核对这张卡，同意清除卡内本酒店权限</label><button id="returnConfirm" type="button">确认退卡</button></div><h2>续卡（同卡、同房间延长有效期）</h2><p style="padding:12px;background:#fff3cd">新发客人卡不在这里办：请到房态图对应房间点「发卡」。卡上的房间与有效期由系统读库决定，本页不允许自填日期。本页只办续卡，且续卡目标<b>只取库内当前在住记录的离店时刻</b>：先把续住登记办好（房态图 → 续住），再来这里逐张续卡。</p><form id="preview"><p id="modeHint">续卡仅支持单房间、禁止开反锁的普通卡；同卡同房间延长，不支持缩短或换房。目标离店由服务端读库，本页只选房间。</p><label>房间<select id="rooms" name="roomId" required style="display:block;width:100%;padding:12px;font:inherit"><option value="">正在加载可用房间</option></select></label><button>读取当前卡并预览</button><small>预览显示的目标时刻就是库内在住记录的离店时刻；卡内有效期已不早于它时会被拒绝（没有真的延长）。</small></form>
<section id="confirmation" hidden><p id="summary"></p><div id="currentCard" style="padding:14px;background:#eef4fb;overflow-wrap:anywhere"></div><label><input id="consent" type="checkbox" style="display:inline;width:auto"><span id="confirmLabel">同意续卡：仅延长这张卡同一房间的有效期</span></label><button id="write">确认续卡</button></section>
<h2>挂失（作废名单卡）</h2>
<p style="padding:12px;background:#fff3cd">丢卡不必在手上：系统把<b>丢失的卡号</b>写入专用测试载体卡（这张卡就成为「作废名单卡」），你再拿它逐锁刷写，旧卡才会失效。<b>制卡成功不等于挂失完成</b> —— 卡刚做好时旧卡仍能开门。</p>
<label>房间<select id="lostRooms" style="display:block;width:100%;padding:12px;font:inherit"><option value="">正在加载可挂失房间</option></select></label>
<button id="lostLookup" type="button">只读查询该房待处理记录</button><p id="lostLookupStatus" role="status"></p>
<label>台账里的丢失卡<select id="lostCards" style="display:block;width:100%;padding:12px;font:inherit"><option value="">请选择要挂失的客人卡</option></select></label>
<label>丢失卡号（十进制）<input id="lostNumber" inputmode="numeric" autocomplete="off" placeholder="选台账会自动填入" style="display:block;width:100%;padding:12px;font:inherit"></label>
<label>作废名单失效时刻<input id="lostExpiry" type="datetime-local" style="display:block;width:100%;padding:12px;font:inherit"></label>
<label><input id="lostDedicated" type="checkbox" style="display:inline;width:auto">我确认读卡区内的是专用测试卡，理解零房间权限不代表卡片物理空白或没有其他用途数据。</label><button id="lostPreview" type="button">挂失预览（不写卡）</button>
<p id="lostStatus" role="status" aria-live="polite" style="padding:14px;background:#eef4fb">尚未开始。</p>
<div id="lostStep" hidden><p id="lostSummary"></p><label><input id="lostConsent" type="checkbox" style="display:inline;width:auto">我已核对丢失卡号及预览中的专用测试载体卡号</label><button id="lostConfirm" type="button">确认制作作废名单卡</button></div>
<div id="lostRetryBox" hidden style="padding:14px;background:#f8d7da"><p><b>上一次写卡结果不明。</b>这张卡可能已经被改过，也可能你已经换了一张卡。请先用上方「读取当前卡（不写卡）」只读核对卡内现状，确认之后再重做；否则会把作废名单写到别的卡上。</p><label><input id="lostAck" type="checkbox" style="display:inline;width:auto">我已只读核对卡内现状，确认重新制作作废名单卡</label><button id="lostRetry" type="button">确认重做</button></div>
<div id="lostVerifyBox" hidden style="padding:14px;background:#fff3cd"><p><b>当前状态：已制卡待刷锁。旧卡此刻仍能开门。</b>请持这张作废名单卡到每把相关门锁刷写，再用旧卡逐把试开，确认打不开门后再点下面这个按钮。</p><button id="lostVerify" type="button">现场核验：旧卡已打不开门</button></div>
<h2>管理卡（总卡 / 楼栋卡 / 楼层卡）</h2>
<p style="padding:12px;background:#fff3cd">管理卡是<b>开门权限卡</b>，不是功能卡。写入前会先清掉这张卡上原有的全部权限（厂商 CE_ClearCard 后再 CE_WriteCard），所以<b>卡上还带着客人房间权限时会被拒绝</b>。三类卡的 mac 都固定为全零，楼栋/楼层按厂商手册取值。</p>
<label>卡型<select id="mcKind" style="display:block;width:100%;padding:12px;font:inherit"><option value="">正在加载卡型</option></select></label>
<label id="mcBuildBox" hidden>楼栋号<input id="mcBuild" type="number" min="1" max="254" inputmode="numeric" autocomplete="off" style="display:block;width:100%;padding:12px;font:inherit"></label>
<label id="mcFloorBox" hidden>楼层号<input id="mcFloor" type="number" min="1" max="255" inputmode="numeric" autocomplete="off" style="display:block;width:100%;padding:12px;font:inherit"></label>
<label>有效期截止<input id="mcEnd" type="datetime-local" style="display:block;width:100%;padding:12px;font:inherit"></label>
<p style="padding:12px;background:#fff8e6">卡内酒店数据读不出（厂商返回 106）时，本系统不会初始化、也不会写：该返回码按中文手册 1300–1308 行有四种成因（空白卡 / 已初始化为其它酒店 / 已在酒店卡上发工程卡 / 扇区不匹配），本批尚未确认软件侧区分方法。请先用伴云或厂商工具把卡准备好。</p>
<button id="mcPreview" type="button">预览（不写卡）</button>
<p id="mcStatus" role="status" aria-live="polite" style="padding:14px;background:#eef4fb">尚未开始。</p>
<div id="mcStep" hidden><p id="mcSummary"></p><label><input id="mcConsent" type="checkbox" style="display:inline;width:auto">我已核对卡型与范围，并接受清空这张卡原有权限</label><button id="mcIssue" type="button">确认写入管理卡</button></div>
<h3>待核实的管理卡写入</h3>
<p style="padding:12px;background:#eef4fb">写卡结果不明时，这里会留下一条记录。收口只有一条路：<b>把那张卡放回发卡器，点「读回核实」</b> —— 卡内内容与当时的意图逐项一致才算写入生效；没有读回证据不会判成功，也不会判「没写」。</p>
<button id="mcRefreshReviews" type="button">刷新待核实</button>
<p id="mcReviewStatus" role="status" aria-live="polite"></p><div id="mcReviewItems"></div>
</section><p id="status" role="status">请先登录。</p><section id="history" hidden><h2>我的发卡记录</h2><button id="refreshHistory">刷新记录</button><p id="historyStatus"></p><div id="historyItems"></div></section></main>
<form id="change" hidden style="max-width:640px;margin:20px auto;padding:20px;background:white"><h2>修改初始密码</h2><label>当前密码<input name="currentPassword" type="password" required autocomplete="current-password"></label><label>新密码<input name="newPassword" type="password" required autocomplete="new-password"></label><label>再次输入新密码<input name="repeat" type="password" required autocomplete="new-password"></label><button>保存新密码</button></form>
<script>
let token='',hotelId=null,operationId=null,busy=false,outdated=false,checkingVersion=false,lastVersionCheck=0,returnOperationId=null;
let deskEpoch=0;const makeDeskGuard=()=>{const epoch=deskEpoch;return()=>epoch===deskEpoch;};
function clearDeskLists(){for(const id of ['rooms','returnRooms','lostRooms','lostCards','mcKind','mcReviewItems','historyItems'])$(id).replaceChildren();for(const id of ['historyStatus','mcReviewStatus','lostStatus','mcStatus'])$(id).textContent='';mcKinds=[];}
let lostOperationId=null,lostEpoch=0,lostPreviewInFlight=false;
function resetLostState(clearInputs=true){lostEpoch++;lostOperationId=null;for(const id of ['lostStep','lostRetryBox','lostVerifyBox'])$(id).hidden=true;for(const id of ['lostDedicated','lostConsent','lostAck'])$(id).checked=false;$('lostSummary').textContent='';$('lostStatus').textContent='';$('lostLookupStatus').textContent='';if(clearInputs){$('lostNumber').value='';$('lostExpiry').value='';}}
const pageVersion='__CARD_DESK_VERSION__';
const $=id=>document.getElementById(id),say=text=>$('status').textContent=text;
const formatTime=value=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value));
async function loadHistory(valid=makeDeskGuard()){const r=await fetch('/api/hotels/'+hotelId+'/room-card/history',{headers:{Authorization:'Bearer '+token}});if(!r.ok)throw Error('card_history_unavailable');const j=await r.json();if(!valid())return;$('historyItems').replaceChildren();$('historyStatus').textContent=j.items.length?'仅显示你有当前房间权限的最近50条本人记录。':'暂无本人发卡记录。';for(const item of j.items){const p=document.createElement('p');p.style.overflowWrap='anywhere';p.textContent=formatTime(item.startedAt)+' · '+item.roomNo+'房间 · '+(item.operation==='return'?'退卡 · ':item.operation==='renew'?'续卡 · ':'发卡 · ')+({verified:item.operation==='return'?'已清卡并读回核对':'写卡并读回成功',failed:'失败',needs_review:'结果需核查，请勿重复发卡'}[item.state]||'结果需核查')+' · 操作号：'+item.operationId;$('historyItems').appendChild(p);}}
async function loadReturnRooms(valid=makeDeskGuard()){const r=await fetch('/api/hotels/'+hotelId+'/room-card/rooms?mode=return',{headers:{Authorization:'Bearer '+token}});if(!r.ok)throw Error('room_list_unavailable');const j=await r.json();if(!valid())return;$('returnRooms').replaceChildren();const first=document.createElement('option');first.value='';first.textContent=j.items.length?'请选择卡内原房间':'没有获准退卡的可用房间';$('returnRooms').appendChild(first);for(const room of j.items){const option=document.createElement('option');option.value=String(room.roomId);option.textContent=room.roomNo+'房间';$('returnRooms').appendChild(option);}}
async function showDesk(){const epoch=++deskEpoch;clearDeskLists();$('desk').hidden=false;$('history').hidden=false;say('登录成功，正在加载工作台…');const loaders=[loadRooms,loadReturnRooms,loadLostRooms,loadLostCards,loadMcKinds,loadMcReviews,loadHistory];const results=await Promise.all(loaders.map(async load=>{let timer,active=true;const valid=()=>active&&epoch===deskEpoch;try{await Promise.race([Promise.resolve().then(()=>load(valid)),new Promise((_,reject)=>{timer=setTimeout(()=>{active=false;reject(Error('load_timeout'));},8000);})]);return true;}catch{return false;}finally{active=false;clearTimeout(timer);}}));if(epoch!==deskEpoch)return;if(!results[6])$('historyStatus').textContent='操作历史暂时加载失败，可稍后刷新。';say(results.every(Boolean)?'请选择需要的卡务操作；写卡和清卡前请核对权限及卡片。':'部分功能列表加载失败或无权限，其他功能可继续核对。');}
$('refreshHistory').onclick=async()=>{if(busy)return;busy=true;try{await loadHistory();}catch{$('historyStatus').textContent='记录加载失败，请稍后刷新。';}finally{busy=false;}};
function showCard(card,target){const lines=[];if(card){lines.push('当前卡号：'+card.cardNumber);lines.push('卡内原权限：'+card.permissionCount+'条');for(const p of card.permissions){lines.push(p.roomNo+'房间；原有效期至：'+(p.expiresAt?formatTime(p.expiresAt)+'（北京时间）':'未识别')+'；允许开反锁：'+(p.allowLockOut===true?'是':p.allowLockOut===false?'否':'未识别'));}if(card.hiddenPermissionCount)lines.push('另有'+card.hiddenPermissionCount+'条未匹配或无权查看的权限，覆盖时也会清除。');lines.push('以上为卡内读取信息，未查询云端挂失状态。');}else{lines.push('当前卡信息未提供。');}$(target).textContent=lines.join(' · ');}
$('inspect').onclick=async()=>{if(busy)return;busy=true;operationId=null;returnOperationId=null;$('returnConfirmation').hidden=true;$('confirmation').hidden=true;$('inspection').hidden=true;$('inspect').disabled=true;say('正在读取当前卡片，请暂勿移动…');try{const j=await api('/api/hotels/'+hotelId+'/room-card/inspect',{});showCard(j.currentCard,'inspection');$('inspection').hidden=false;say('查卡完成，本次未写卡。');}catch(e){failure(e);}finally{busy=false;$('inspect').disabled=false;}};
async function loadRooms(valid=makeDeskGuard()){const r=await fetch('/api/hotels/'+hotelId+'/room-card/rooms?mode=renew',{headers:{Authorization:'Bearer '+token}});if(!r.ok)throw Error('room_list_unavailable');const j=await r.json();if(!valid())return;const select=$('rooms');select.replaceChildren();const first=document.createElement('option');first.value='';first.textContent=j.items.length?'请选择房间':'没有获准续卡的可用房间';select.appendChild(first);for(const room of j.items){const option=document.createElement('option');option.value=String(room.roomId);option.textContent=room.roomNo+'房间';select.appendChild(option);}}
async function checkVersion(manual=false){if(checkingVersion||(!manual&&Date.now()-lastVersionCheck<5000))return;checkingVersion=true;lastVersionCheck=Date.now();try{const r=await fetch('/card-desk/version',{cache:'no-store'});if(!r.ok)throw Error();const j=await r.json();if(j.version!==pageVersion){outdated=true;$('updateNotice').hidden=false;$('versionStatus').textContent='发现新版本：'+j.version;}else{$('versionStatus').textContent='当前为最新版本。';}}catch{$('versionStatus').textContent='暂时无法检查更新，可稍后重试。';}finally{checkingVersion=false;}}
$('checkUpdate').onclick=()=>checkVersion(true);$('refreshPage').onclick=()=>{if(busy){$('versionStatus').textContent='操作正在进行，请等结果显示后再刷新。';return;}if(operationId||returnOperationId||token){if(!confirm('刷新会清除当前预览并退出登录，确定刷新吗？'))return;}location.reload();};
window.addEventListener('focus',()=>checkVersion());window.addEventListener('online',()=>checkVersion());document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkVersion();});checkVersion();
async function api(path,body,signal){if(outdated&&path.includes('/room-card/'))throw Error('page_outdated');const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body),...(signal?{signal}:{})});const j=await r.json();if(!r.ok)throw Error(j.error||'request_failed');return j;}
const messages={report_lost_carrier_same_as_lost:'载体卡号与丢失卡号完全相同，本次未写卡。请停止并核对卡片。',report_lost_carrier_unverified:'无法确认专用测试载体的身份或可读房间权限，本次未写卡。请停止操作并核查，不能据此判定空白卡。',report_lost_temporarily_disabled:'挂失写卡暂未开放，本次没有接触或写入卡片。请不要反复尝试。',dedicated_test_card_confirmation_required:'请确认已放入专用测试卡。',return_original_mismatch:'当前卡与所选房间不符，或不是支持的单房间普通卡，请重新查卡核对。',renew_single_room_required:'此续卡入口仅支持一条房间权限的普通卡，请使用伴云来处理多房间卡。',renew_original_mismatch:'当前卡原房间或权限与本次续卡不符，请重新查卡核对。',renew_extension_required:'卡内有效期已经不早于库内离店时刻（没有真的延长），请先在房态图办续住登记，再回来续卡。',renew_target_mismatch:'库内这间房的离店时刻已经变了，本次未写卡。请刷新房态、重新打开续住登记后再逐张续卡。',not_checked_in:'这间房现在没有在住的入住记录，没有可写的目标离店时刻，不能续卡。',stay_departure_unreadable:'这间房的在住记录读不出离店时刻，不能凭猜测续卡。',stay_departure_expired:'这间房的离店时刻已经过了，请先核对入住记录，不能续卡。',card_stay_unavailable:'卡务没有提供在住记录读取能力，本次没有续卡。',stay_changed:'这间房的在住记录在预览之后变了（退房、换客或离店被改），本次未写卡；请重新预览。',encoder_busy:'发卡器正被本机另一项操作使用，请等待操作结束后再读取。',encoder_connect_failed:'无法连接发卡器，请检查USB连接，并退出可能占用发卡器的伴云来客户端。',card_unreadable:'未能读取卡片，请确认卡片已放稳，再重新读取。',card_permission_read_failed:'卡内权限读取失败，请确认使用本酒店测试卡；不要直接重新发卡。',card_changed:'卡片已被更换，本次未写卡。请放回要操作的卡并重新读取预览。',card_runtime_unavailable:'本机发卡组件或配置不可用，请联系Codex检查。',encoder_disconnect_failed:'释放发卡器连接失败，请联系Codex核查后再操作。',card_result_uncertain:'卡片可能已发生改变，结果需要核查。请保持卡片现状，不要重复发卡。',op_not_permitted:'当前账号没有可用的发卡权限，请联系管理员。',invalid_expiry:'离店时间无效或已过期，请重新选择。',session_not_ready:'登录状态需要更新，请退出后重新登录。',confirmation_required:'请先核对信息并勾选覆盖确认。',page_outdated:'页面已有更新，请先点击上方刷新到新版，重新登录后再操作。',approval_required:'此岗位要求审批，当前不能发卡。',room_out_of_scope:'房间不在你的授权范围内。',room_unavailable:'房间当前不可用。',preview_expired:'预览已过期，请重新预览。',preview_not_found:'预览已失效或已提交，请先核查操作结果。',mapping_changed:'房间与门锁的关联已变化，请重新预览。',card_service_unavailable:'服务未完成操作，请核查记录后再处理。',legacy_issue_preview_removed:'新发客人卡已改到房态图对应房间办理：请打开房态图，点该房间的「发卡」。本页只办续卡，不再接受自填离店日期。',card_review_pending:'这张卡上一次的写入结果还没有核实（服务端有记录）。请先用「查卡」只读核对卡内实际内容，再按核实结果处理；核实前不允许再写这张卡。',card_review_evidence_unclear:'读回的内容不足以判断上次写入是否生效（卡内权限与目标、旧值都不一致，或仍有其它房间权限）。请保持卡片现状并联系管理员处理，本次没有改动卡片。',card_review_store_unavailable:'待核实记录暂时读不到，为安全起见本次不办理写卡。请稍后重试或联系管理员检查数据库。',review_not_found:'这条待核实记录已经被处理或不属于本酒店，请刷新后重新核对。',invalid_loss_card:'丢失卡号格式不对：只填 6–20 位十进制数字（不要带空格、字母或掩码符号）。',invalid_loss_expiry:'作废名单失效时刻无效或已过去，请重新选择。',report_lost_pending:'这间房还有一笔挂失没走完（待写卡或已制卡待刷锁）。请先把那一笔写完并现场核验，再办新的挂失。',report_lost_already_written:'这一笔已经制好作废名单卡，不能重复写。请直接持卡刷锁后做现场核验。',report_lost_already_verified:'这一笔已经现场核验失效并闭环，不需要再操作。',report_lost_not_written:'这一笔还没制作作废名单卡，不能直接做现场核验。',report_lost_result_uncertain:'上一次写卡结果不明，不能直接重试。请先只读核对卡内现状，再勾选确认重做。',report_lost_write_in_progress:'这一笔正在写卡（可能是另一个窗口在操作）。请等它结束后刷新，不要重复点确认。',preview_expired:'预览已过期（超过两分钟）。请重新预览后再确认写卡。',report_lost_unsupported:'厂商 SDK 没有取消挂失的接口，已挂失的卡不能在本软件里恢复，请按换卡或补卡处理。',card_holds_permission:'这张卡上还有客人房间权限，不能拿来写管理卡。请换一张卡。',card_state_unreadable:'这张卡的内容读不清，无法确认清卡会不会毁掉别人的权限。请换一张卡。',card_state_unresolved:'这张卡的卡内酒店数据读不出（厂商 106：可能是空白卡、别家酒店的卡或扇区不匹配）。本系统不做初始化也不写，请先用伴云或厂商工具把卡准备好。',card_uid_mismatch:'卡片已被更换，本次未写卡。请放回原卡重新预览。',card_kind_not_issuable:'这个卡型不能在本机发行。',review_not_found:'这条待核实记录不存在或不属于本酒店，请刷新后重试。'};
function sayReturn(text){say(text);$('returnStatus').hidden=false;$('returnStatus').textContent=text;}
function failure(e){say(messages[e.message]||'操作未完成：'+e.message);}
/* ── 挂失（作废名单卡）：三态各自一句话，制卡成功绝不写成「挂失完成」 ── */
const sayLost=text=>{$('lostStatus').textContent=text;};
const 是十进制卡号=v=>v.length>=6&&v.length<=20&&[...v].every(ch=>ch>='0'&&ch<='9');
async function apiGet(path){const r=await fetch(path,{headers:{...(token?{Authorization:'Bearer '+token}:{})}});const j=await r.json();if(!r.ok)throw Error(j.error||'request_failed');return j;}
async function loadLostRooms(valid=makeDeskGuard()){try{const j=await apiGet('/api/hotels/'+hotelId+'/lost-card/rooms');if(!valid())return;const sel=$('lostRooms');sel.replaceChildren();const first=document.createElement('option');first.value='';first.textContent=j.items.length?'请选择房间':'没有获准挂失的房间';sel.appendChild(first);for(const room of j.items){const o=document.createElement('option');o.value=String(room.roomId);o.textContent=room.roomNo+'房间';sel.appendChild(o);}}catch{if(valid())sayLost('可挂失房间加载失败，请稍后刷新。');}}
async function loadLostCards(valid=makeDeskGuard()){try{const j=await apiGet('/api/hotels/'+hotelId+'/lost-card/cards');if(!valid())return;const sel=$('lostCards');sel.replaceChildren();const first=document.createElement('option');first.value='';first.textContent=j.items.length?'请选择要挂失的客人卡（也可手输卡号）':'台账里没有可挂失的客人卡，请手输卡号';sel.appendChild(first);for(const c of j.items){const o=document.createElement('option');o.value=c.cardNumber;o.dataset.roomId=String(c.roomId);o.textContent=c.roomNo+'房间 · 尾号'+c.cardNumberTail+' · '+(c.operationType==='renew'?'续卡':'发卡')+' · '+formatTime(c.issuedAt);sel.appendChild(o);}}catch{if(valid())sayLost('台账选卡加载失败，可手输卡号继续。');}}
function invalidateLostPreview(){const had=!!lostOperationId||lostPreviewInFlight;resetLostState(false);if(had)sayLost('页面预览已失效；可能存在待处理台账，请先核对台账，勿重复提交。');}
for(const id of ['lostRooms','lostNumber','lostExpiry'])$(id).addEventListener(id==='lostRooms'?'change':'input',invalidateLostPreview);
$('lostDedicated').addEventListener('change',()=>{if(!$('lostDedicated').checked)invalidateLostPreview();});
$('lostLookup').onclick=async()=>{if(busy)return;const roomId=Number($('lostRooms').value);if(!Number.isSafeInteger(roomId)||roomId<=0){$('lostLookupStatus').textContent='请先选择获授权的房间。';return;}const epoch=lostEpoch,ctrl=new AbortController();let timer;busy=true;$('lostLookup').disabled=true;$('lostLookupStatus').textContent='正在只读查询…';try{const request=fetch('/api/hotels/'+hotelId+'/lost-card/open?roomId='+roomId,{headers:{Authorization:'Bearer '+token},signal:ctrl.signal}).then(async r=>{const j=await r.json();if(!r.ok)throw Error('lookup_failed');return j;});const j=await Promise.race([request,new Promise((_,reject)=>{timer=setTimeout(()=>{ctrl.abort();reject(Error('lookup_timeout'));},8000);})]);if(epoch!==lostEpoch)return;$('lostLookupStatus').textContent=j.found?'存在待处理记录，状态：'+(j.state==='written_pending_brush'?'已制卡待刷锁':'待处理（不能据此判断是否写卡）')+'；丢失卡尾号：'+j.lostCardNumberTail+'。请联系管理员核对，勿重复提交。':'当前未查到开放记录；不代表提交一定失败或不存在历史记录，请联系管理员核对。';}catch{if(epoch===lostEpoch)$('lostLookupStatus').textContent='查询未确认，请联系管理员核对，勿重复提交。';}finally{clearTimeout(timer);busy=false;$('lostLookup').disabled=false;}};
$('lostCards').onchange=()=>{invalidateLostPreview();const o=$('lostCards').selectedOptions[0];if(!o||!o.value)return;$('lostNumber').value=o.value;const roomId=o.dataset.roomId;if(roomId)$('lostRooms').value=roomId;};
$('lostPreview').onclick=async()=>{if(busy)return;const dedicated=$('lostDedicated').checked;resetLostState(false);const requestEpoch=lostEpoch;const roomId=Number($('lostRooms').value),number=$('lostNumber').value.trim(),expiry=$('lostExpiry').value;if(!roomId){sayLost('请先选择房间。');return;}if(!是十进制卡号(number)){sayLost('丢失卡号必须是 6–20 位十进制数字（不要带空格、字母或掩码符号）。');return;}if(!expiry){sayLost('请填写作废名单的失效时刻。');return;}if(!dedicated){sayLost('请确认已放入专用测试卡。');return;}const 毫秒=new Date(expiry).getTime();if(!Number.isFinite(毫秒)||毫秒<=Date.now()){sayLost('作废名单失效时刻必须是将来的时间。');return;}busy=true;lostPreviewInFlight=true;lostOperationId=null;$('lostStep').hidden=true;$('lostVerifyBox').hidden=true;const ctrl=new AbortController();let previewTimer;try{const request=api('/api/hotels/'+hotelId+'/lost-card/preview',{roomId,lostCardNumber:number,expiresAt:new Date(毫秒).toISOString(),dedicatedTestCardConfirmed:true},ctrl.signal);const j=await Promise.race([request,new Promise((_,reject)=>{previewTimer=setTimeout(()=>{ctrl.abort();reject(Error('lost_preview_timeout'));},8000);})]);if(requestEpoch!==lostEpoch)return;lostOperationId=j.operationId;$('lostSummary').textContent='当前状态：待写卡（还没有写任何卡）· 房间：'+j.roomNo+' · 丢失卡号：'+j.lostCardNumber+' · 专用测试载体卡号：'+j.carrierCardNumber+' · 作废名单失效：'+formatTime(j.expiresAt)+'（北京时间）。预览两分钟内有效。';$('lostConsent').checked=false;$('lostStep').hidden=false;sayLost('预览不会写卡。请核对丢失卡号及测试载体卡号无误；零房间记录不代表卡片空白。');}catch(e){if(requestEpoch===lostEpoch)sayLost(messages[e.message]||'预览结果未确认，可能存在待处理台账；请先核对台账，勿重复提交。');}finally{clearTimeout(previewTimer);lostPreviewInFlight=false;busy=false;}};
async function 写作废名单卡(acknowledge){
 if(busy||!lostOperationId)return;
 const 勾=$('lostConsent').checked;
 if(!勾){sayLost('请先核对卡号并勾选确认。');return;}
 if(acknowledge&&!$('lostAck').checked){sayLost('请先只读核对卡内现状并勾选确认重做。');return;}
 busy=true;$('lostConfirm').disabled=true;$('lostRetry').disabled=true;const id=lostOperationId;
 try{sayLost('正在写作废名单卡，请勿移动卡片…');
  const j=await api('/api/hotels/'+hotelId+'/lost-card/confirm',acknowledge?{operationId:id,confirm:true,acknowledgeResultUncertain:true}:{operationId:id,confirm:true});
  lostOperationId=id;$('lostStep').hidden=true;$('lostRetryBox').hidden=true;$('lostVerifyBox').hidden=false;
  sayLost('当前状态：已制卡待刷锁 · 房间：'+j.roomNo+' · 作废名单卡号：'+(j.cancelCardNumber||'（读回未给出）')+'。'+(j.message||'旧卡此刻仍能开门，必须逐锁刷写后才失效。'));
 }catch(e){
  if(e.message==='card_result_uncertain'){lostOperationId=id;$('lostRetryBox').hidden=false;$('lostAck').checked=false;
   sayLost('写卡结果不明：卡可能已被改过。请保持卡片现状，先用「读取当前卡（不写卡）」只读核对，再决定是否重做。操作号：'+id);}
  else if(['report_lost_already_written','report_lost_already_verified','report_lost_result_uncertain','preview_not_found','preview_expired','confirmation_required','report_lost_temporarily_disabled','report_lost_carrier_unverified','card_changed','card_unreadable'].includes(e.message)){
   if(e.message==='report_lost_result_uncertain'){$('lostRetryBox').hidden=false;$('lostAck').checked=false;}
   sayLost(e.message==='preview_expired'?'载体预览绑定已失效，本次未写卡；请联系管理员核对待处理台账，暂勿重复预览。':(messages[e.message]||e.message));}
  else sayLost('写卡结果需要核查，请保持卡片现状、不要重复操作。操作号：'+id);
 }finally{busy=false;$('lostConfirm').disabled=false;$('lostRetry').disabled=false;}
}
$('lostConfirm').onclick=()=>写作废名单卡(false);
$('lostRetry').onclick=()=>写作废名单卡(true);
$('lostVerify').onclick=async()=>{if(busy||!lostOperationId)return;busy=true;$('lostVerify').disabled=true;try{const j=await api('/api/hotels/'+hotelId+'/lost-card/verify',{operationId:lostOperationId,confirm:true});$('lostVerifyBox').hidden=true;sayLost('当前状态：现场验证失效（挂失闭环）· 房间：'+j.roomNo+' · 丢失卡号：'+j.lostCardNumber+'。已确认旧卡打不开门。');}catch(e){sayLost(messages[e.message]||'现场核验未完成：'+e.message);}finally{busy=false;$('lostVerify').disabled=false;}};

/* ── 管理卡（总卡 / 楼栋卡 / 楼层卡）：预览 → 确认写入 → 待核实读回核实 ── */
let mcKinds=[],mcBody=null,mcOperationId=null;
const 是整数=v=>/^\d+$/.test(v);
const 新操作号=()=>typeof crypto!=='undefined'&&crypto.randomUUID?crypto.randomUUID():'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,ch=>{const r=Math.random()*16|0;return (ch==='x'?r:(r&8|4)).toString(16);});
const sayMc=text=>{$('mcStatus').textContent=text;};
async function loadMcKinds(valid=makeDeskGuard()){
 try{const j=await apiGet('/api/hotels/'+hotelId+'/manage-cards');
  if(!valid())return;mcKinds=j.kinds.filter(k=>k.issuable);
  const sel=$('mcKind');sel.replaceChildren();
  const first=document.createElement('option');first.value='';first.textContent=mcKinds.length?'请选择卡型':'没有可在本机发行的管理卡型';sel.appendChild(first);
  for(const k of mcKinds){const o=document.createElement('option');o.value=k.kind;o.textContent=k.label+' · '+k.scopeText;sel.appendChild(o);}
  sayMc(j.runtimeAvailable?'请选择卡型并填写参数，预览不会写卡。':'本机写卡通道未接入：只能预览，确认写入会失败。');
 }catch{if(valid())sayMc('管理卡能力表加载失败，请稍后刷新。');}
}
function mcSyncFields(){
 const k=mcKinds.find(x=>x.kind===$('mcKind').value),f=k?k.fields:[];
 $('mcBuildBox').hidden=!f.includes('buildNo');$('mcFloorBox').hidden=!f.includes('floorNo');
 mcBody=null;mcOperationId=null;$('mcStep').hidden=true;
}
$('mcKind').onchange=mcSyncFields;
$('mcPreview').onclick=async()=>{
 if(busy)return;
 const kind=$('mcKind').value;if(!kind){sayMc('请先选择卡型。');return;}
 const end=$('mcEnd').value;if(!end){sayMc('请填写有效期截止时间。');return;}
 const 毫秒=new Date(end).getTime();if(!Number.isFinite(毫秒)||毫秒<=Date.now()){sayMc('有效期截止必须是将来的时间。');return;}
 const 体={cardKind:kind,endDate:new Date(毫秒).toISOString()};
 if(!$('mcBuildBox').hidden){const b=$('mcBuild').value.trim();if(!是整数(b)||Number(b)<1||Number(b)>254){sayMc('楼栋号必须是 1–254 的整数。');return;}体.buildNo=Number(b);}
 if(!$('mcFloorBox').hidden){const f=$('mcFloor').value.trim();if(!是整数(f)||Number(f)<1||Number(f)>255){sayMc('楼层号必须是 1–255 的整数。');return;}体.floorNo=Number(f);}
 busy=true;mcBody=null;mcOperationId=null;$('mcStep').hidden=true;
 try{const j=await api('/api/hotels/'+hotelId+'/manage-cards/preview',体);
  mcBody=体;mcOperationId=新操作号();
  $('mcSummary').textContent='即将写入：'+j.label+' · 楼栋 '+j.scope.buildNo+' · 楼层 '+j.scope.floorNo+' · 锁 MAC '+j.scope.mac+' · 有效期至 '+formatTime(j.validity.endDate)+'（北京时间）。'+(j.allowInitBlankCard?'放入空白卡会先初始化。':'放入空白卡会被拒绝。')+' 预览不会写卡。';
  $('mcConsent').checked=false;$('mcStep').hidden=false;sayMc('预览不会写卡。请核对后勾选确认。');
 }catch(e){sayMc(messages[e.message]||'预览未完成：'+e.message);}
 finally{busy=false;}
};
$('mcIssue').onclick=async()=>{
 if(busy||!mcBody||!mcOperationId)return;
 if(!$('mcConsent').checked){sayMc('请先核对并勾选确认。');return;}
 busy=true;$('mcIssue').disabled=true;const id=mcOperationId;
 try{sayMc('正在写入管理卡，请勿移动卡片…');
  const j=await api('/api/hotels/'+hotelId+'/manage-cards/issue',Object.assign({},mcBody,{confirmed:true,operationId:id}));
  $('mcStep').hidden=true;mcBody=null;mcOperationId=null;
  sayMc('管理卡已写入，读回核对通过：'+j.label+' · 楼栋 '+j.buildNo+' · 楼层 '+j.floorNo+' · 有效期至 '+formatTime(j.endDate)+'（北京时间）。'+(j.initializedBlankCard?'（本次把空白卡初始化成了本酒店卡）':'')+' 请取卡试门。');
  await loadMcReviews();
 }catch(e){
  if(e.message==='card_uid_mismatch')sayMc('卡片已被更换，本次未写卡。请放回原卡重新预览。');
  else if(e.message==='card_holds_permission')sayMc('这张卡上还有客人房间权限（带着某把锁的 MAC），不能拿来写管理卡。请换一张卡。');
  else if(e.message==='card_state_unreadable')sayMc('这张卡的内容读不清，无法确认清卡会不会毁掉别人的权限。请换一张卡。');
  else if(e.message==='card_state_unresolved')sayMc('这张卡的卡内酒店数据读不出（厂商 106：可能是空白卡、别家酒店的卡或扇区不匹配）。本系统不做初始化也不写，请先用伴云或厂商工具把卡准备好。');
  else if(e.message==='card_review_pending')sayMc('这张卡上一笔写入还没核实，不能重写。请到下方「待核实的管理卡写入」用读回核实。操作号：'+id);
  else if(e.message==='card_result_uncertain')sayMc('写卡结果不明：卡可能已被改过。请保持卡片现状，先用「读取当前卡（不写卡）」核对，再到下方「待核实的管理卡写入」读回核实。操作号：'+id);
  else if(['confirmation_required','op_not_permitted','session_not_ready','card_kind_not_issuable','invalid_fields','validity_past','validity_invalid','preview_expired','card_runtime_unavailable','card_review_store_unavailable'].includes(e.message))sayMc(messages[e.message]||e.message);
  else sayMc('写卡结果需要核查，请保持卡片现状、不要重复操作。操作号：'+id);
 }
 finally{busy=false;$('mcIssue').disabled=false;}
};
async function loadMcReviews(valid=makeDeskGuard()){
 try{const j=await apiGet('/api/hotels/'+hotelId+'/manage-cards/reviews');
  if(!valid())return;$('mcReviewItems').replaceChildren();
  $('mcReviewStatus').textContent=j.items.length?j.note:'没有待核实的管理卡写入。';
  for(const item of j.items){
   const box=document.createElement('div');box.style.padding='12px';box.style.background='#fff3cd';box.style.marginTop='8px';
   const p=document.createElement('p');p.style.overflowWrap='anywhere';
   p.textContent='卡号 '+item.cardNumber+' · 记于 '+formatTime(item.createdAt)+' · 原因：'+(item.reason||'未说明')+' · 操作号：'+item.operationId;
   const b=document.createElement('button');b.type='button';b.textContent='放入这张卡并读回核实';
   b.onclick=async()=>{
    if(busy)return;busy=true;b.disabled=true;
    try{const r=await api('/api/hotels/'+hotelId+'/manage-cards/reviews/'+item.reviewId+'/verify',{confirm:true});
     $('mcReviewStatus').textContent=r.state==='written'?'已核实为写入生效（读回与当时的意图逐项一致）。':r.message;
     await loadMcReviews();
    }catch(e){$('mcReviewStatus').textContent=messages[e.message]||('核实未完成：'+e.message);}
    finally{busy=false;b.disabled=false;}
   };
   box.appendChild(p);box.appendChild(b);$('mcReviewItems').appendChild(box);
  }
 }catch{if(valid())$('mcReviewStatus').textContent='待核实记录加载失败，请稍后刷新。';}
}
$('mcRefreshReviews').onclick=()=>{if(busy)return;loadMcReviews();};
$('login').onsubmit=async e=>{e.preventDefault();if(busy)return;busy=true;try{const d=Object.fromEntries(new FormData(e.target));const j=await api('/api/auth/login',d);e.target.password.value='';deskEpoch++;resetLostState();clearDeskLists();token=j.token;hotelId=j.hotelId;$('login').hidden=true;if(j.mustChangePassword){$('change').hidden=false;say('请先修改初始密码，再进入工作台。');return;}await showDesk();}catch(e){failure(e);}finally{busy=false;}};
$('change').onsubmit=async e=>{e.preventDefault();if(busy)return;const d=Object.fromEntries(new FormData(e.target));if(d.newPassword!==d.repeat){say('两次输入的新密码不一致。');return;}busy=true;try{await api('/api/auth/change-password',{currentPassword:d.currentPassword,newPassword:d.newPassword});e.target.reset();$('change').hidden=true;await showDesk();}catch(e){failure(e);}finally{busy=false;}};
$('logout').onclick=async()=>{if(busy)return;const oldToken=token;const logoutEpoch=++deskEpoch;resetLostState();clearDeskLists();token='';hotelId=null;operationId=null;returnOperationId=null;mcBody=null;mcOperationId=null;$('mcStep').hidden=true;$('mcReviewItems').replaceChildren();$('mcReviewStatus').textContent='';$('returnConfirmation').hidden=true;$('desk').hidden=true;$('history').hidden=true;$('historyItems').replaceChildren();$('inspection').hidden=true;$('inspection').textContent='';$('confirmation').hidden=true;$('login').hidden=false;if(!oldToken){say('本机已退出。');return;}say('本机已退出，正在确认服务器会话撤销…');const ctrl=new AbortController();let timer;let revoked=false;try{const request=fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+oldToken},body:'{}',signal:ctrl.signal}).then(async r=>{if(!r.ok)throw Error('logout_failed');const j=await r.json();return j.revoked===true;});revoked=await Promise.race([request,new Promise((_,reject)=>{timer=setTimeout(()=>{ctrl.abort();reject(Error('logout_timeout'));},8000);})]);}catch{}finally{clearTimeout(timer);}if(!revoked){$('logoutNotice').hidden=false;$('logoutNotice').textContent='上一会话的服务器撤销未确认，请联系管理员核对。';}if(logoutEpoch===deskEpoch&&!token)say(revoked?'本机已退出，服务器会话已撤销。':'本机已退出；服务器会话撤销未确认，请联系管理员核对。');};
$('preview').onsubmit=async e=>{e.preventDefault();if(busy)return;busy=true;operationId=null;returnOperationId=null;$('returnConfirmation').hidden=true;$('confirmation').hidden=true;try{const d=new FormData(e.target);/* 只报房间：卡内目标有效期由服务端读库内当前在住记录的离店时刻，网页不再提供任何日期。 */const j=await api('/api/hotels/'+hotelId+'/room-card/renew-preview',{roomId:Number(d.get('roomId'))});operationId=j.operationId;$('write').textContent='确认续卡';$('confirmLabel').textContent='同意续卡：仅延长这张卡同一房间的有效期。写入中断可能导致卡片需要处理。';$('summary').textContent='续卡 · 房间：'+j.roomNo+'；目标离店（库内）：'+formatTime(j.expiresAt)+'（北京时间）'+'。预览两分钟内有效。';showCard(j.currentCard,'currentCard');$('consent').checked=false;$('confirmation').hidden=false;say('请核对以上信息，预览不会写卡。');}catch(e){failure(e);}finally{busy=false;}};
$('returnRooms').onchange=()=>{returnOperationId=null;$('returnConfirmation').hidden=true;};
$('returnPreview').onclick=async()=>{if(busy)return;const roomId=Number($('returnRooms').value);if(!roomId){sayReturn('请先选择卡内原房间。');return;}busy=true;returnOperationId=null;operationId=null;$('confirmation').hidden=true;$('returnConfirmation').hidden=true;$('inspection').hidden=true;try{sayReturn('正在读取退卡预览，尚未清卡…');const j=await api('/api/hotels/'+hotelId+'/room-card/return-preview',{roomId});returnOperationId=j.operationId;$('returnSummary').textContent='退卡核对：卡号'+j.cardNumber+'；原房间'+j.roomNo+'；原到期'+formatTime(j.expiresAt)+'。确认后将清除本酒店权限。预览两分钟内有效。';$('returnConsent').checked=false;$('returnConfirmation').hidden=false;sayReturn('请核对原卡，预览不会清卡。');}catch(e){sayReturn(messages[e.message]||'Operation failed: '+e.message);}finally{busy=false;}};
$('returnConfirm').onclick=async()=>{if(busy||!returnOperationId)return;if(!$('returnConsent').checked){sayReturn('请先核对原卡并勾选退卡确认。');return;}busy=true;$('returnConfirm').disabled=true;const id=returnOperationId;returnOperationId=null;try{sayReturn('正在退卡，请勿移动卡片…');const j=await api('/api/hotels/'+hotelId+'/room-card/return-confirm',{operationId:id,confirmClear:true});sayReturn(j.state==='verified'&&j.auditSaved?'退卡成功，已读回确认本酒店权限为空。请取卡测试原房间门锁。':j.state==='failed'&&!j.cardMayBeModified?(messages[j.error]||'本次未清卡，请核查。'):'退卡结果需要核查，请保持卡片现状，勿重复操作。操作号：'+id);}catch(e){if(['preview_expired','mapping_changed','confirmation_required','page_outdated','room_out_of_scope','room_unavailable','approval_required','op_not_permitted'].includes(e.message)){sayReturn(messages[e.message]);}else sayReturn('退卡结果需要核查，请勿重复操作。操作号：'+id);}finally{busy=false;$('returnConfirm').disabled=false;$('returnConfirmation').hidden=true;try{await loadHistory();}catch{}}};
$('preview').onchange=()=>{operationId=null;$('confirmation').hidden=true;};
$('write').onclick=async()=>{if(busy||!operationId)return;if(!$('consent').checked){say('请先核对信息并勾选续卡确认。');return;}busy=true;$('write').disabled=true;const id=operationId;operationId=null;try{say('正在续卡，请勿移开卡片。');const j=await api('/api/hotels/'+hotelId+'/room-card/confirm',{operationId:id,confirmReplace:true});say(j.state==='verified'&&j.auditSaved?'续卡成功，读回核对通过。请取卡测试开门。':j.state==='failed'&&j.cardMayBeModified===false?(messages[j.error]||'本次未写卡，请核查错误原因。')+' 操作号：'+id:'需要核查，操作号：'+id+'。请保持卡片现状，勿重复写卡。');}catch(e){say('本次结果需要核查，操作号：'+id+'。请勿重复写卡。');}finally{try{await loadHistory();}catch{$('historyStatus').textContent='记录加载失败，请稍后刷新。';}busy=false;$('write').disabled=false;$('confirmation').hidden=true;}};
</script></html>`;

export const CARD_DESK_VERSION=createHash('sha256').update(PAGE_TEMPLATE).digest('hex').slice(0,12);
export const CARD_DESK_HTML=PAGE_TEMPLATE.replaceAll('__CARD_DESK_VERSION__',CARD_DESK_VERSION);
