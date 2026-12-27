/* 设备/卡片分类；发卡器酒店级登记仅在显式可信服务端授权和来源配置后可提交，卡务执行保持关闭。 */
(function(){
'use strict';
const CONFIRM='CONFIRM_EXISTING_ISSUER_FOR_CURRENT_HOTEL';
// HTTP uses the original authenticated API; credentials only go to the local foreground terminal.
function mountExistingIssuerConfirmation(root,{hotelName,callAuthorizedApi,currentOwner}={}){
 if(!root||typeof root.append!=='function'||typeof callAuthorizedApi!=='function'||typeof currentOwner!=='function'||typeof hotelName!=='string'||!hotelName.trim())throw Error('original-product-confirmation-ui-ports-required');
 const owner=currentOwner();if(!owner||typeof owner!=='object'||typeof owner.then==='function')throw Error('current-page-owner-required');
 let closed=false,evidence=null,savedRef=null,registrationAttempted=false,existingRegistrationVerified=false;
 const live=()=>{try{return !closed&&currentOwner()===owner;}catch{return false;}};
 const d=root.ownerDocument,section=d.createElement('section'),nodes={};
 const finishExisting=r=>{
  if(r?.existingRegistrationVerified!==true)return false;
  const e=r.existingRegistration;
  if(r.snapshotOnly!==true||r.executionEnabled!==false||r.registrationAuthorized!==false||r.state!=='local-registration-observed'||!e||
   !['hotelId','roomId','localIssuerId'].every(k=>Number.isSafeInteger(e[k])&&e[k]>0)||typeof e.roomNo!=='string'||!e.roomNo.trim()||
   typeof e.vendorIssuerId!=='string'||!e.vendorIssuerId||typeof e.deviceSeq!=='string'||!e.deviceSeq||e.vendorIssuerId!==r.vendorIssuerId||e.deviceSeq!==r.deviceSeq||
   typeof r.evidenceRef!=='string'||!r.evidenceRef||!Number.isSafeInteger(r.expiresAt)||r.expiresAt<=Date.now())throw Error('existing-registration-unconfirmed');
  existingRegistrationVerified=true;evidence=null;savedRef=r.evidenceRef;
  for(const name of ['check','save','register']){nodes[name].disabled=true;nodes[name].hidden=true;}
  nodes.statusCheck.disabled=false;nodes.details.textContent='已核对本地既有发卡机：'+e.deviceSeq+'；厂家设备标识：'+e.vendorIssuerId+'；房间：'+e.roomNo+'。';
  nodes.status.textContent='现有登记已核对，沿用原绑定，无需再次保存或登记；本页未读写卡，也未证明当前硬件在线。';return true;
 };

 const el=(name,tag,text)=>{const n=d.createElement(tag);if(text)n.textContent=text;nodes[name]=n;section.append(n);return n;};
 el('title','h2','核对现有发卡机');
 el('note','p','当前酒店：'+hotelName+'。人工确认的账号范围不是厂家租户认证；沿用原绑定，不初始化或重新绑定。本页不读写卡，不证明当前硬件在线。');
 const scopeCheck=el('scopeCheck','input');scopeCheck.type='checkbox';
 el('scopeLabel','p','我确认本次本人正常登录的厂家账号用于当前酒店。此确认仅为本人账号使用范围声明。');
 const scope=el('scope','button','确认本进程账号使用范围'),login=el('login','button','本人允许本机终端正常登录厂家账号'),read=el('read','button','核对本地既有登记（不查询厂家）');
 const cloud=el('cloud','button','查询厂家关联的发卡机'),cloudResult=el('cloudResult','p');
 cloud.disabled=true;
  function attachInspection(button,output,confirmRead,submit){
 let busy=false
 async function click(){
  if(busy)return
  busy=true
  button.disabled=true
  output.textContent='等待确认，仅查询卡片'
  try{
   if(await confirmRead()!==true){output.textContent='已取消，未请求读卡';return}
   output.textContent='正在查询，请勿重复点击'
   const {status,body}=await submit({method:'POST',body:{confirmation:'READ_CARD_ONCE'}})
   if(status===200&&body?.readConfirmed===true&&body.blankVerified===false&&body.writeAuthorized===false){
    const n=body.entries
    if(['guest','absent'].includes(body.cardTypeState)&&(n===null||Number.isSafeInteger(n)&&n>=0&&n<=64)){
     output.textContent='读卡成功。'+(body.cardTypeState==='guest'?'返回客卡类型。':'未返回卡片类型。')+(n===null?'未返回授权列表':'返回记录数 '+n)+'。未判定空白卡，未授权写卡'
     return
    }
   }
   if(status===503&&body?.reason==='inspection-limit'){output.textContent='授权记录超过本地核验上限64条，未确认，未自动重试';return}output.textContent=({403:'权限核验未通过，可能已读取，结果不可用',409:'本次操作已失效或正在处理，请核对状态'})[status]??'读卡结果未确认，未自动重试'
  }catch{output.textContent='读卡状态未知，未自动重试'}
  finally{busy=false;button.disabled=false}
 }
 button.addEventListener('click',click)
 return ()=>button.removeEventListener('click',click)
}

  const inspect=el('inspect','button','单次读取测试卡（不写卡）'),summary=el('summary','p');
  inspect.type='button';inspect.disabled=true;
  attachInspection(inspect,summary,()=>live()&&window.confirm('请确认已核对当前酒店和发卡机，并已放置授权测试卡。仅读取一次，不写卡。'),async req=>{
   if(!live())throw Error('closed');
   let body;
   try{body=await callAuthorizedApi('inspect-once',req.body)}catch(e){
    if(live()&&e?.inspectionLimit===true)return {status:503,body:{reason:'inspection-limit',automaticRetry:false}};
    throw e
   }
   if(!live())throw Error('closed');
   return {status:200,body};
  });
 cloud.addEventListener('click',()=>checkNetworkIssuer({button:cloud,result:cloudResult,live}));
 const details=el('details','p'),check=el('check','input');check.type='checkbox';
 el('label','p','我已核对：以上现有发卡机属于当前酒店，沿用原绑定。');
 const save=el('save','button','保存本人设备归属确认'),register=el('register','button','明确登记本酒店发卡机一次'),statusCheck=el('statusCheck','button','仅查本地发卡机登记'),status=el('status','p');
 scope.disabled=true;login.disabled=true;read.disabled=true;save.disabled=true;register.disabled=true;statusCheck.disabled=true;
 scopeCheck.addEventListener('change',()=>{if(live())scope.disabled=!scopeCheck.checked;});
 check.addEventListener('change',()=>{if(live())save.disabled=existingRegistrationVerified||!evidence||!check.checked||Date.now()>=evidence.expiresAt;});
 scope.addEventListener('click',async()=>{if(!live()||scope.disabled)return;scope.disabled=true;scopeCheck.disabled=true;status.textContent='正在确认本进程账号使用范围……';try{const r=await callAuthorizedApi('scope',{confirmation:'CONFIRM_MY_MANUFACTURER_ACCOUNT_FOR_CURRENT_HOTEL'});if(!live())return;if(r?.accountScopeConfirmed!==true||r.scopeSemantics!=='human-confirmed-account-scope'||r.manufacturerTenantIdVerified!==false)throw Error();login.disabled=false;status.textContent='本进程账号范围已确认，未持久保存；请单独允许本机正常登录。';}catch(e){if(live())status.textContent=typeof loginNotConfigured87==='symbol'&&e===loginNotConfigured87?'当前服务未配置账号范围确认入口，尚未进入厂家登录。':'账号范围确认结果未知，不自动重试。';}});
 login.addEventListener('click',async()=>{if(!live()||login.disabled)return;login.disabled=true;status.textContent='请切换到本软件前台黑窗口，按提示在本机输入账号密码。';try{const r=await callAuthorizedApi('login',{confirmation:'ALLOW_LOCAL_MANUFACTURER_LOGIN'});if(!live())return;if(r?.authenticated!==true||r.credentialsOnlyInLocalTerminal!==true)throw Error();cloud.disabled=false;inspect.disabled=false;read.disabled=false;statusCheck.disabled=false;status.textContent='登录已完成。请点击“查询厂家关联的发卡机”核实云端关联。';}catch(e){if(live())status.textContent=typeof loginNotConfigured87==='symbol'&&e===loginNotConfigured87?'当前服务未配置厂家登录入口，请管理员核对服务版本。':'登录结果未确认；本页不自动重试。';}});
 read.addEventListener('click',async()=>{if(!live()||read.disabled)return;statusCheck.disabled=true;read.disabled=true;save.disabled=true;status.textContent='正在执行单次只读查询……';try{const r=await callAuthorizedApi('observe',{confirmation:'READ_BOUND_ISSUER'});if(!live())return;statusCheck.disabled=true;if(r?.snapshotOnly!==true||r.registrationAuthorized!==false||r.executionEnabled!==false||typeof r.evidenceRef!=='string'||!Number.isSafeInteger(r.expiresAt))throw Error();if(finishExisting(r))return;statusCheck.disabled=true;evidence=r;savedRef=r.evidenceRef;statusCheck.disabled=false;details.textContent='设备序列：'+r.deviceSeq+'；厂家设备标识：'+r.vendorIssuerId+'；观察状态：'+r.cloudStateAtObservation+'。仅为观察时的快照。';status.textContent='请核对酒店和设备后勾选，2分钟内保存。';}catch(e){if(live()){if(typeof expiredObservation49==='symbol'&&e===expiredObservation49){login.disabled=false;status.textContent='本次设备查询的登录窗口已结束，结果未确认。请重新确认厂家登录，不自动重试。';}else status.textContent='未取得可核对结果，不自动重试。';}}finally{if(live())statusCheck.disabled=!login.disabled;}});
 save.addEventListener('click',async()=>{if(!live()||existingRegistrationVerified||save.disabled||!evidence)return;statusCheck.disabled=true;save.disabled=true;check.disabled=true;const ref=evidence.evidenceRef;evidence=null;status.textContent='正在保存设备归属确认……';try{const r=await callAuthorizedApi('confirm',{evidenceRef:ref,confirmation:CONFIRM});if(!live())return;statusCheck.disabled=true;if(r?.saved!==true||r.executionEnabled!==false)throw Error();register.disabled=false;status.textContent='设备归属已保存；需要再单独点击明确登记，实体制卡仍未启用。';}catch{if(live())status.textContent='保存未收核或提交未知；请只读核查，不自动重试。';}finally{if(live())statusCheck.disabled=false;}});
 register.addEventListener('click',async()=>{if(!live()||existingRegistrationVerified||register.disabled||!savedRef)return;statusCheck.disabled=true;register.disabled=true;registrationAttempted=true;status.textContent='正在登记本酒店本地发卡机……';try{const r=await callAuthorizedApi('register',{evidenceRef:savedRef,confirmation:'REGISTER_ISSUER'});if(!live())return;statusCheck.disabled=true;if(r?.registered!==true||r.executionEnabled!==false||r.physicalConnectionVerified!==false)throw Error();status.textContent='本地登记完成；实体读写卡及开门仍需本人逐项现场确认。';}catch{if(live())status.textContent='登记未收核或提交未知；禁止重试，请只读核查。';}finally{if(live())statusCheck.disabled=false;}});
 statusCheck.addEventListener('click',async()=>{
  if(!live()||statusCheck.disabled)return;
  const canObserve=!read.disabled;
  for(const node of [statusCheck,read,save,check,register])node.disabled=true;
  check.checked=false;evidence=null;savedRef=null;details.textContent='';
  status.textContent='正在核查本地登记…';
  try{
   const r=await callAuthorizedApi('status',{confirmation:'CHECK_LOCAL_REGISTRATION_ONLY'});
   if(!live())return;
   if(!r||Object.keys(r).length!==5||typeof r.localMatch!=='boolean'||r.cloudStateAtObservation!=='unknown'||r.registrationAuthorized!==false||r.executionEnabled!==false||r.automaticRetry!==false)throw Error();
   status.textContent=(r.localMatch?'本地登记匹配。':'本地未查到匹配登记。')+'未核验厂家绑定或设备在线，不能据此重复登记或发卡。';
  }catch{if(live())status.textContent='本地登记未确认，不自动重试。'}
  finally{if(live()){statusCheck.disabled=false;read.disabled=!canObserve;check.disabled=!canObserve;}}
 });
 root.append(section);return Object.freeze({close(){closed=true;evidence=null;savedRef=null;for(const n of Object.values(nodes))n.disabled=true;}});
}

let existingIssuerView=null,existingIssuerOwner=null;
function disposeExistingIssuerView(){const old=existingIssuerView;existingIssuerView=null;existingIssuerOwner=null;if(old)old.close();}

/* Hotel-level local registration only. Preview is read-only; register is one explicit attempt. */
function mountIssuerAddForm(container,{preview,register,isCurrent=()=>true,onCancel=()=>{}}={}){
 if(!container||typeof preview!=='function'||typeof register!=='function'||typeof isCurrent!=='function')throw Error('issuer-form-ports-required');
 container.innerHTML='<form aria-label="添加发卡器"><h2>登记已有发卡器</h2><p>登记到本酒店设备管理，不关联某一客房。不在厂家添加、重绑、初始化或读写卡。</p><label>设备铭牌序列号<input name="issuerSerial" type="text" autocomplete="off" maxlength="64" required></label><button type="button" data-preview>读取已核定归属</button><div data-candidate></div><label><input name="issuerConsent" type="checkbox">我已核对序列及本酒店归属，确认登记到本酒店</label><p role="status" aria-live="polite">请先输入铭牌序列，读取可信归属。历史证据不代表当前在线。</p><button type="submit" disabled>确认登记一次</button><button type="button" data-cancel>取消</button></form>';
 const form=container.querySelector('form'),serial=form.elements.namedItem('issuerSerial'),consent=form.elements.namedItem('issuerConsent'),status=form.querySelector('[role="status"]'),candidateNode=form.querySelector('[data-candidate]'),read=form.querySelector('[data-preview]'),submit=form.querySelector('[type="submit"]');
 let disposed=false,pending=false,attempted=false,candidate=null,sequence=0;
 const active=()=>!disposed&&container.isConnected&&isCurrent();
 const validText=(v,max=256)=>typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\u0000-\u001f\u007f-\u009f]/u.test(v);
 const gate=()=>{submit.disabled=!active()||pending||attempted||!candidate||!consent.checked||serial.value!==candidate.deviceSeq;read.disabled=pending||attempted;serial.disabled=pending||attempted;};
 serial.oninput=()=>{candidate=null;consent.checked=false;candidateNode.textContent='';sequence++;gate();};consent.onchange=gate;
 read.onclick=async()=>{
  if(!active()||pending||attempted)return;
  const value=serial.value;if(!validText(value,64)){status.textContent='请填写有效的铭牌序列号，不含控制字符。';return;}
  pending=true;candidate=null;consent.checked=false;const mine=++sequence;gate();status.textContent='正在只读核对登记权限和已有厂家归属…';
  try{const d=await preview({deviceSeq:value});if(!active()||mine!==sequence||serial.value!==value)return;
   if(!d||d.deviceSeq!==value||!validText(d.vendorIssuerId)||!validText(d.evidenceRef)||d.manualEvidenceConfirmed!==true||d.executionEnabled!==false)throw Error();
   candidate=Object.freeze({deviceSeq:d.deviceSeq,vendorIssuerId:d.vendorIssuerId,evidenceRef:d.evidenceRef});candidateNode.textContent='待登记序列：'+d.deviceSeq+'；厂家设备编号：'+d.vendorIssuerId+'；人工核定依据：'+d.evidenceRef+'。这不证明USB或设备当前在线。';status.textContent='请核对上方归属，并勾选本次登记确认。';
  }catch(error){if(active()&&mine===sequence){candidateNode.textContent='';status.textContent=error?.previewIssue==='readonly'?'当前为查询专用模式，登记预览已停用。请使用当前绑定查询。':error?.previewIssue==='unconfigured'?'登记服务配置不完整，未保存。请管理员核对服务配置。':'未取得当前有权登记的可信归属；未保存。请由管理员核定登记专用权限及已有厂家证据来源。';}}
  finally{pending=false;if(active())gate();}
 };
 form.onsubmit=async event=>{
  event.preventDefault();if(!active()||pending||attempted||!candidate||!consent.checked||serial.value!==candidate.deviceSeq)return;
  attempted=true;pending=true;const captured=candidate;gate();status.textContent='正在提交本次酒店级登记，请勿重复操作…';
  try{const r=await register({...captured,confirmation:'REGISTER_ISSUER'});if(!active())return;
   if(!r||r.registered!==true||!Number.isSafeInteger(r.localIssuerId)||r.localIssuerId<1||r.revision!==1||r.executionEnabled!==false||r.physicalConnectionVerified!==false||r.automaticRetry!==false)throw Error();
   status.textContent='本酒店登记已保存，数据库生成的本地发卡器编号：'+r.localIssuerId+'。厂家绑定保持原样，USB/实体连通未验收，卡务执行仍关闭。';
  }catch{if(active())status.textContent='本次登记未取得可信提交回执，可能尚未保存或结果待核对。不会自动重试；请先只读核对原设备及登记审计，勿再次添加。';}
  finally{pending=false;candidate=null;if(active())gate();}
 };
 const cancel=()=>{if(disposed)return;disposed=true;sequence++;serial.value='';consent.checked=false;candidate=null;container.replaceChildren();onCancel();};form.querySelector('[data-cancel]').onclick=cancel;
 return Object.freeze({dispose:cancel});
}

let currentIssuerForm=null;
function disposeIssuerForm(){disposeExistingIssuerView();const previous=currentIssuerForm;currentIssuerForm=null;if(previous)previous.dispose();}
const originalMarkNavigation=标记导航;
标记导航=function(...args){disposeIssuerForm();return originalMarkNavigation(...args);};
const originalClearIssuerSession=clearSession;
clearSession=function(...args){
 const view=existingIssuerView,form=currentIssuerForm;
 existingIssuerView=null;existingIssuerOwner=null;currentIssuerForm=null;
 let failures=0,result;
 try{
  try{if(view)view.close();}catch{failures|=1;}
  try{if(form)form.dispose();}catch{failures|=2;}
 }finally{result=originalClearIssuerSession(...args);}
 if(failures)throw Error('issuer-cleanup-'+failures);
 return result;
};
const devices=[['lock','门锁管理','厂家APP添加','房间绑定网关证据（只读）'],['access','门禁管理','厂家APP添加','门禁 / 通道锁（厂家APP添加）'],['gateway','网关管理','厂家APP添加','网关列表（只读）'],['issuer','发卡机管理','电脑端添加与测试','发卡器当前绑定（只读）'],['power','取电开关管理','厂家APP添加','取电历史（只读）'],['elevator','电梯控制器','厂家APP添加','梯控（厂家APP添加）']];
const cards=[['总卡','全酒店管理范围'],['楼栋卡','指定楼栋'],['楼层卡','指定楼栋及楼层'],['多门卡','逐门核对权限'],['乘梯卡','指定电梯与楼层'],['梯控设置卡','厂家定义梯控配置'],['取电开关设置卡','厂家定义取电配置'],['挂失卡','厂家定义挂失处理'],['退房卡','厂家定义退房处理']];
function active(group,key){标记导航(group);document.querySelectorAll('[data-management-child]').forEach(x=>{const yes=x.dataset.managementChild===key;x.classList.toggle('active',yes);if(yes)x.setAttribute('aria-current','page');else x.removeAttribute('aria-current');});}
function showDevice(index){if(!auth)return;const [key,name,add,heading]=devices[index];绘制设备();active('devices','device-'+key);$('connected-title').textContent=name;$('breadcrumb').textContent='设备管理 / '+name;
 const body=$('connected-body'),ledger=body.firstElementChild,panel=ledger.nextElementSibling;
 // 原查询按钮与处理器原样保留，仅按原标题把片段分入各子页。
 if(panel){let current=null;for(const node of Array.from(panel.childNodes)){if(node.nodeType===1&&node.tagName==='H2'){current=document.createElement('div');current.className='device-query-group';current.dataset.heading=node.textContent;panel.insertBefore(current,node);}if(current&&node!==current)current.appendChild(node);}for(const g of panel.querySelectorAll('.device-query-group'))g.hidden=g.dataset.heading!==heading;}
 if(key==='lock'&&panel){const target=Array.from(panel.querySelectorAll('.device-query-group')).find(g=>g.dataset.heading===heading);const select=$('power-room');if(target&&select){const label=document.createElement('label');label.textContent='台账绑定房间 ';label.appendChild(select);target.insertBefore(label,target.children[1]);}}
 ledger.hidden=key!=='lock';
 const hero=document.createElement('section');hero.className='surface';hero.style.padding='24px';hero.innerHTML='<h2>'+esc(name)+'</h2><p>分类沿用原版设备管理。仅核对添加方式、已有绑定与只读返回；实时连接状态以真实验收为准。</p><div class="category-grid"><article><small>添加入口</small><button class="button secondary" id="device-add-guide">'+esc(add)+'</button></article><article><small>配置 / 绑定情况</small><strong>待只读核对</strong><p>下方查询取得可信结果后显示。未查询不视为已绑定。</p></article><article><small>连接状态</small><strong>待现场验收</strong><p>绑定或历史记录不能证明当前在线。</p></article></div><div id="device-add-note" role="status">尚未执行添加、测试或设备控制。</div>';
 if(key==='gateway'&&panel){const group=Array.from(panel.querySelectorAll('.device-query-group')).find(g=>g.dataset.heading===heading);if(group)gatewayWorkspace(group);}
 body.prepend(hero);
 if(key==='power'&&panel){const history=Array.from(panel.querySelectorAll('.device-query-group')).find(g=>g.dataset.heading===heading);const binding=Array.from(panel.querySelectorAll('.device-query-group')).find(g=>g.dataset.heading==='房间绑定网关证据（只读）');if(history&&binding)powerWorkspace(history,binding);}
 if(key==='issuer'){
  const confirmExisting=document.createElement('button');confirmExisting.type='button';confirmExisting.className='button secondary';confirmExisting.textContent='确认现有发卡机属于本酒店';
  const confirmationHost=$('device-add-note');confirmationHost.parentNode.insertBefore(confirmExisting,confirmationHost);
  confirmExisting.onclick=()=>{
   disposeIssuerForm();const identity=auth,host=$('device-add-note');if(!identity||!host)return;host.replaceChildren();
   const owner=Object.freeze({}),signature=i=>JSON.stringify([i?.hotelId,i?.credentialId??null,i?.sessionId??null,i?.staffNo??null,i?.expiresAt??null]),captured=signature(identity);existingIssuerOwner=owner;
   const currentOwner=()=>auth===identity&&signature(auth)===captured&&existingIssuerOwner===owner&&host.isConnected&&$('device-add-note')===host?owner:null;
   existingIssuerView=mountExistingIssuerConfirmation(host,{hotelName:document.querySelector('.hotel-switch strong')?.textContent||'当前酒店（请核对）',currentOwner,callAuthorizedApi:(step,input)=>{if(currentOwner()!==owner)throw Error('issuer-page-owner-changed');if(step==='inspect-once')return api('/api/hotels/'+identity.hotelId+'/room-card/inspect-once',input);return api('/api/hotels/'+identity.hotelId+'/existing-issuer-confirmation/'+step,input);}});
  };
  $('device-add-guide').textContent='添加发卡器';
  $('device-add-guide').onclick=()=>{
   disposeIssuerForm();
   const host=$('device-add-note');
   const identity=auth;currentIssuerForm=mountIssuerAddForm(host,{isCurrent:()=>auth===identity&&$('device-add-note')===host,preview:input=>api('/api/hotels/'+identity.hotelId+'/issuer-registration/preview',input),register:input=>api('/api/hotels/'+identity.hotelId+'/issuer-registration/register',input),onCancel:()=>{if($('device-add-note')===host)host.textContent='已关闭登记表；若已提交请先只读核对，本页不会自动重试。';}});
  };
  return;
 }
 $('device-add-guide').onclick=()=>{$('device-add-note').textContent=key==='issuer'?'请在发卡器所在电脑使用正常厂家工具添加并测试连接；保留现有绑定，不重新初始化。此按钮仅显示步骤，不连接厂家、不读写卡。':'请在厂家APP正常添加此类设备，再核对本地房间或楼层映射。本页不登录厂家、不添加设备或修改绑定。';};
}
function powerWorkspace(history,binding){
 const room=$('power-room'),month=$('power-month');if(!room||!month)return;
 const workspace=document.createElement('section');workspace.className='surface';workspace.style.padding='20px';
 workspace.innerHTML='<h2>取电开关</h2><p>按台账关联房间核对，历史与设备状态分开显示。厂家APP添加设备；本软件不新增绑定、白名单或通断电。</p><div id="power-shared-room"></div><p id="power-room-state" role="status"></p><div role="tablist" aria-label="取电开关工作区"><button type="button" role="tab" id="power-tab-device" aria-controls="power-device-page">设备核对</button><button type="button" role="tab" id="power-tab-history" aria-controls="power-history-page">历史记录</button></div><section role="tabpanel" id="power-device-page" aria-labelledby="power-tab-device"><p>设备清单、MAC、关联门锁MAC、取电模式及白名单卡片尚未取得可信接口，当前未接入。空白不表示没有设备。</p><p>当前连接：未核实；当前通电：未核实；控制执行：关闭。</p></section><section role="tabpanel" id="power-history-page" aria-labelledby="power-tab-history"><p id="power-month-help" role="status">请选择已结束月份；当前及未来月份不查询。界面按北京时间，厂家月份时区须另有可信配置。</p><p>历史仅显示原接口前50条，尚无翻页入口；不表示完整历史。</p></section>';
 history.parentNode.insertBefore(workspace,history);
 workspace.querySelector('#power-shared-room').appendChild(room.closest('label'));
 const devicePage=workspace.querySelector('#power-device-page'),historyPage=workspace.querySelector('#power-history-page');
 binding.hidden=false;devicePage.appendChild(binding);historyPage.appendChild(history);
 const tabs=[workspace.querySelector('#power-tab-device'),workspace.querySelector('#power-tab-history')];
 function activate(index){tabs.forEach((tab,i)=>{tab.setAttribute('aria-selected',String(index===i));tab.tabIndex=index===i?0:-1;});devicePage.hidden=index!==0;historyPage.hidden=index!==1;}
 tabs.forEach((tab,index)=>{tab.onclick=()=>activate(index);tab.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?1:1-index;activate(next);tabs[next].focus();};});
 const roomState=workspace.querySelector('#power-room-state'),help=workspace.querySelector('#power-month-help');
 function roomFeedback(){if(!workspace.isConnected)return;roomState.textContent=room.value?'当前台账关联房间：'+(room.selectedOptions[0]?.textContent||'待核对')+'。台账关联不证明厂家已绑定或设备在线。':'请选择台账关联房间；没有可选项时先读取本地设备台账，不能据此判断取电设备不存在。';}
 function monthFeedback(){try{const range=取电历史月份范围(month.value);help.textContent='所选 '+month.value+' 为已结束月份，可手动查询。厂家时区未确认或与北京时间不符时服务端仍会拒绝；不自动重试。';}catch(e){help.textContent=e.message||'月份无效，请重新选择。';}}
 const oldRoom=room.onchange,oldMonth=month.onchange;
 room.onchange=event=>{if(oldRoom)oldRoom.call(room,event);roomFeedback();};month.onchange=event=>{if(oldMonth)oldMonth.call(month,event);monthFeedback();};



 roomFeedback();monthFeedback();activate(0);
}
// 只读网关工作区；沿用原 api 的员工会话及服务端权限。
function gatewayRows(reply){
 const states={online:'厂家报告在线',offline:'厂家报告离线',unknown:'厂家状态未知'};
 if(reply?.ok!==true||!Array.isArray(reply.items)||reply.items.length>50||reply.fullLocalInventoryVerified!==false||reply.paginationScope!=='vendor-page-filtered-to-authorized-local-gateways')throw Error('网关响应范围不完整，未显示。');
 const ids=new Set();
 return reply.items.map(x=>{
  if(!x||!Number.isSafeInteger(x.localGatewayId)||x.localGatewayId<1||ids.has(x.localGatewayId)||!Object.hasOwn(states,x.cloudReportedState)||x.physicalReachabilityVerified!==false||x.controlImplemented!==false||!Number.isSafeInteger(x.gatewayType)||!Number.isSafeInteger(x.stateCode)||typeof x.capabilityEvidencePresent!=='boolean'||(x.capabilityEvidencePresent?(!Number.isSafeInteger(x.capabilityCode)||x.capabilityCode<0):x.capabilityCode!==null))throw Error('网关字段不完整，未显示。');
  ids.add(x.localGatewayId);return {id:x.localGatewayId,type:x.gatewayType,state:x.cloudReportedState,stateLabel:states[x.cloudReportedState],capability:x.capabilityEvidencePresent?String(x.capabilityCode):'厂家未提供'};
 });
}
function gatewayWorkspace(group){
 const identity=auth;let rows=null,loading=false,page=0,revision=0;
 group.innerHTML='<h2>网关列表</h2><p>查询已有厂家绑定；新增网关请在厂家APP办理。本页不修改绑定、不搜索信号、不控制设备。</p><div class="bulk-tools"><label>本地网关编号 <input id="gw-search" type="search" placeholder="筛选本次查询结果"></label><label>厂家报告状态 <select id="gw-state"><option value="">全部</option><option value="online">厂家报告在线</option><option value="offline">厂家报告离线</option><option value="unknown">厂家状态未知</option></select></label><label>厂家页码 <input id="gw-page" type="number" min="1" max="42949673" step="1" value="1"></label><button id="gw-load" class="button secondary">查询本页</button></div><p id="gw-result" role="status">尚未查询；未取得列表不等于没有网关。</p><div id="gw-table"></div><div id="gw-detail" aria-live="polite"></div><p>每页最多50条厂家数据，仅显示当前员工有权查看并已映射的网关。空页仍可能有后续厂家页；不提供虚构的总数或尾页。厂家状态不等于现场连通。</p>';
 const search=group.querySelector('#gw-search'),state=group.querySelector('#gw-state'),pageInput=group.querySelector('#gw-page'),button=group.querySelector('#gw-load'),result=group.querySelector('#gw-result'),table=group.querySelector('#gw-table'),detail=group.querySelector('#gw-detail');
 const alive=()=>auth===identity&&group.isConnected;
 function draw(){
  detail.textContent='';if(rows===null){table.textContent='尚无可显示的可信结果。';return;}
  const matches=rows.filter(x=>(!search.value.trim()||String(x.id).includes(search.value.trim()))&&(!state.value||x.state===state.value));
  table.innerHTML='<p>厂家第 '+(page+1)+' 页，本次授权映射结果 '+rows.length+' 台，筛选显示 '+matches.length+' 台</p>'+(matches.length?'<table style="width:100%"><thead><tr><th>本地网关编号</th><th>厂家状态</th><th>绑定映射</th><th>现场连通</th><th>操作</th></tr></thead><tbody>'+matches.map(x=>'<tr><td>'+x.id+'</td><td>'+esc(x.stateLabel)+'</td><td>已匹配本地权限映射</td><td>未核实</td><td><button class="button secondary" data-gw-detail="'+x.id+'">详情</button></td></tr>').join('')+'</tbody></table>':rows.length?'没有符合筛选条件的结果。':'本厂家页未返回当前员工有权查看的已映射网关；不能认定现场没有网关。');
  table.querySelectorAll('[data-gw-detail]').forEach(b=>b.onclick=()=>{if(!alive())return;const x=rows.find(r=>r.id===Number(b.dataset.gwDetail));if(!x)return;detail.innerHTML='<section class="surface" style="padding:16px"><h3>网关 '+x.id+' 详情</h3><dl><dt>厂家状态</dt><dd>'+esc(x.stateLabel)+'</dd><dt>厂家类型代码</dt><dd>'+x.type+'</dd><dt>厂家能力代码</dt><dd>'+esc(x.capability)+'</dd><dt>现场可达性</dt><dd>未核实</dd></dl><p>仅GW03–07协议返回，类型代码不推断型号；尚未取得关联门锁清单、信号和控制能力，不显示猜测数据。</p></section>';});
 }
 search.oninput=draw;state.onchange=draw;
 pageInput.oninput=()=>{revision++;rows=null;draw();result.textContent='页码已改变，请查询本页。';};
 button.onclick=async()=>{
  if(!alive()||loading)return;
  const n=Number(pageInput.value);if(!Number.isSafeInteger(n)||n<1||n>42949673){rows=null;draw();result.textContent='页码必须为1至42949673的整数。';return;}
  const captured=pageInput.value,capturedRevision=revision;loading=true;button.disabled=true;rows=null;draw();result.textContent='正在查询厂家页…';
  try{const reply=await api('/api/hotels/'+identity.hotelId+'/gateway-list?'+new URLSearchParams({startNum:(n-1)*50,pageSize:50}));if(!alive()||pageInput.value!==captured||revision!==capturedRevision)return;rows=gatewayRows(reply);page=n-1;draw();result.textContent='本页查询完成；只显示当前授权映射范围。';}
  catch(e){if(alive()&&pageInput.value===captured&&revision===capturedRevision){rows=null;draw();result.textContent='查询未完成：'+e.message+'。不能据此判断设备离线。';}}
  finally{loading=false;if(alive())button.disabled=false;}
 };
 draw();
}

function showCard(index){if(!auth)return;const [name,scope]=cards[index];document.body.classList.remove('db-frontdesk');active('cards','card-'+index);$('connected-title').textContent=name;$('breadcrumb').textContent='卡片管理 / '+name;$('connected-status').textContent='卡片分类与说明沿用初版；本入口执行端保持关闭，未读取卡片。';$('connected-body').innerHTML='<section class="surface" style="padding:24px"><h2>'+esc(name)+'</h2><p>'+esc(scope)+'</p><div class="category-grid"><article><small>分类</small><strong>'+ (index<5?'管理卡':'功能卡')+'</strong></article><article><small>厂家能力 / 权限</small><strong>待核实</strong></article><article><small>执行端</small><strong>保持关闭</strong></article></div><p>卡型与范围须由服务端能力、当前员工权限和厂家协议共同核对。本页分类可见不代表支持发行或有权办理。</p><button class="button primary" disabled>读卡 / 制卡暂不可执行</button><p>'+(name==='多门卡'?'套门客人卡仍从房态图办理：主房加子房合计最多4房，复用客人资料和有效期，不另造套门类型或附加入住收费。':'住客发卡、续卡与退房仍从对应房间办理；功能卡不等于前台业务操作。')+'</p></section>';mountGuestCardWorkflow();mountCardReconciliation();mountOpenCardReviewList();}

function cardReconcileConclusion(reply){
 const certain=reply&&(reply.state==='resolved'||reply.state==='closed')&&(reply.outcome==='written'||reply.outcome==='not_written');
 if(!certain)return '结果仍不确定；需本人在场另行明确确认实体核对，不要重发写卡或再次回收。本页仅查询台账，未读取实体卡。';
 return '原台账状态：'+(reply.state==='resolved'?'已收口':'已关闭')+'；结论：'+(reply.outcome==='written'?'已写入生效':'确认未写入')+'。本页仅查询原台账，未读取实体卡；不执行任何重写或回收。';
}
function mountCardReconciliation(){
 const identity=auth,section=document.createElement('section');section.className='surface';section.style.padding='24px';
 section.innerHTML='<h2>管理卡操作只读对账</h2><p>用之前写卡或回收返回的操作号查询原台账，不读实体卡、不重发制卡或回收。分类名称不决定这笔操作的卡型；接口结果以当前酒店与员工权限为准。接口未配置或权限不足时不提供结果，不代表记录不存在。</p><label>操作号<input id="card-reconcile-id" autocomplete="off" maxlength="36" placeholder="完整操作号"></label><button class="button secondary" id="card-reconcile-query">只读查询</button><div id="card-reconcile-result" role="status">尚未查询。未返回结果不代表没有操作记录。</div>';
 $('connected-body').appendChild(section);
 const input=section.querySelector('#card-reconcile-id'),button=section.querySelector('#card-reconcile-query'),result=section.querySelector('#card-reconcile-result');
 let loading=false,revision=0;const alive=()=>auth===identity&&section.isConnected;
 input.oninput=()=>{revision++;result.textContent='操作号已改变，请重新只读查询。';};
 button.onclick=async()=>{
  if(!alive()||loading||busy)return;
  const operation=String(input.value||'').trim().toLowerCase();
  if(!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(operation)){result.textContent='请填写完整操作号，不输入卡号或密码。';return;}
  const version=revision;loading=true;button.disabled=true;result.textContent='正在只读查询原操作记录…';
  const current=()=>alive()&&version===revision&&input.value.trim().toLowerCase()===operation;
  try{
   const reply=await api('/api/hotels/'+identity.hotelId+'/manage-cards/reviews/by-operation/'+encodeURIComponent(operation));
   if(!current())return;
   if(!reply||typeof reply.operationId!=='string'||reply.operationId.toLowerCase()!==operation)throw Error('operation-mismatch');
   result.innerHTML=cardReconcileConclusion(reply);
  }catch(e){if(current())result.textContent=e?.已拒绝?'当前员工无权查看、操作号不属于当前酒店或请求被拒绝。未执行读写卡，请按原权限核对。':'查询未完成，结果仍待核实；不会自动重试或重发写卡/回收。';}
  finally{loading=false;if(alive())button.disabled=false;}
 };
}

function openManageReviewRows(reply){
 const uuid=/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
 if(!reply||!Array.isArray(reply.items)||reply.items.length>200)throw Error('open-review-list-invalid');
 const seen=new Set();return reply.items.map(x=>{
  if(!x||typeof x.reviewId!=='string'||!uuid.test(x.reviewId)||seen.has(x.reviewId.toLowerCase())||typeof x.operationId!=='string'||!uuid.test(x.operationId)||typeof x.createdAt!=='string'||x.createdAt.length>64||!Number.isFinite(Date.parse(x.createdAt)))throw Error('open-review-list-invalid');
  seen.add(x.reviewId.toLowerCase());return Object.freeze({operationId:x.operationId,createdAt:x.createdAt});
 });
}
function mountOpenCardReviewList(){
 const identity=auth,section=document.createElement('section');section.className='surface';section.style.padding='24px';
 section.innerHTML='<h2>原管理卡未决操作列表（只读）</h2><p>本列表来自原软件当前酒店获准的管理卡台账，不是同欣设备、持卡人或当前分类的完整卡片清单。原接口最多返回最近200条未结记录，未提供总数或翻页。实体读回、制卡与回收保持关闭。</p><button class="button secondary" id="open-review-refresh">只读读取未决操作</button><div id="open-review-status" role="status">尚未查询；没有列表不等于没有未决操作。</div><div id="open-review-table"></div>';
 $('connected-body').appendChild(section);
 const button=section.querySelector('#open-review-refresh'),status=section.querySelector('#open-review-status'),table=section.querySelector('#open-review-table');let loading=false;
 const current=()=>auth===identity&&section.isConnected;
 button.onclick=async()=>{
  if(!current()||loading||busy)return;
  loading=true;button.disabled=true;table.replaceChildren();status.textContent='正在只读读取原管理卡未决台账…';
  try{
   const reply=await api('/api/hotels/'+identity.hotelId+'/manage-cards/reviews');
   if(!current())return;
   const records=openManageReviewRows(reply);
   status.textContent=records.length?'本次返回 '+records.length+' 条原台账未决记录，不能据此判定卡片实际状态。':'本次原台账未返回未决管理卡记录；不代表厂家没有记录或实体卡已核实。';
   if(!records.length)return;
   let query='',page=0;const pageSize=20;
   function draw(){
   if(!current()||busy)return;
   const filtered=records.map((x,index)=>({...x,index})).filter(x=>x.operationId.toLowerCase().includes(query.toLowerCase()));const pages=Math.max(1,Math.ceil(filtered.length/pageSize));page=Math.min(page,pages-1);const visible=filtered.slice(page*pageSize,(page+1)*pageSize);
   table.innerHTML='<label>操作号筛选 <input id="open-review-filter" type="search" maxlength="36"></label><p>已返回 '+records.length+' 条；筛选 '+filtered.length+' 条。本地第 '+(page+1)+' / '+pages+' 页，每页20条；原接口仍最多200条，不新增查询。</p>'+(!visible.length?'<p role="status">没有符合操作号筛选的未决记录。</p>':'<table style="width:100%"><caption>当前员工获准查看的原台账未决操作</caption><thead><tr><th scope="col">序号</th><th scope="col">登记时间</th><th scope="col">状态</th><th scope="col">只读详情</th></tr></thead><tbody>'+visible.map(x=>'<tr><td>'+(x.index+1)+'</td><td>'+esc(时刻(x.createdAt))+'</td><td>原台账待读回核实</td><td><details><summary>查看操作号</summary><p>操作号：<code>'+esc(x.operationId)+'</code></p><p>仅是原台账未决意图，不证明已写入或未写入。完整卡号、卡内权限和原始原因不在此显示。</p><button type="button" class="button secondary" data-open-review-index="'+x.index+'">填入上方对账号（不查询）</button></details></td></tr>').join('')+'</tbody></table>')+'<button type="button" id="open-review-prev"'+(page===0?' disabled':'')+'>上一页</button><button type="button" id="open-review-next"'+(page+1>=pages?' disabled':'')+'>下一页</button>';
   const filter=table.querySelector('#open-review-filter');filter.value=query;filter.onchange=()=>{if(!current()||busy)return;query=filter.value.trim().slice(0,36);page=0;draw();};
   table.querySelector('#open-review-prev').onclick=()=>{if(current()&&!busy&&page>0){page--;draw();}};
   table.querySelector('#open-review-next').onclick=()=>{if(current()&&!busy&&page+1<pages){page++;draw();}};
   table.querySelectorAll('[data-open-review-index]').forEach(b=>b.onclick=()=>{
    if(!current()||busy)return;const record=records[Number(b.dataset.openReviewIndex)],input=$('card-reconcile-id');if(!record||!input||!input.isConnected)return;
    input.value=record.operationId;if(typeof input.oninput==='function')input.oninput();input.focus();status.textContent='已填入上方操作号；尚未查询、未读取实体卡，请手动点原只读查询。';
   });
   }
   draw();
  }catch(e){if(current()){table.replaceChildren();status.textContent=e?.已拒绝?'当前员工无权查看或请求被拒绝；不能判断未决记录不存在。':'未取得可信原台账列表，旧结果已清除；请稍后手动只读重试，不要重发制卡或回收。';}}
  finally{loading=false;if(current())button.disabled=false;}
 };
}

function mountGuestCardWorkflow(){
 const section=document.createElement('section');section.className='surface';section.style.padding='24px';
 section.innerHTML='<h2>住客卡与在住业务</h2><p>管理卡分类不代替住客卡。先只读刷新获准房间，再选择在住房间；下列入口只打开原业务表单，保存或制卡仍需在原表单确认。多房间卡沿用同一住客及有效期，不另增入住或费用。</p><button class="button secondary" id="card-stay-reload">只读刷新在住房间</button><label>在住房间 <select id="card-stay-room" disabled><option value="">请先刷新</option></select></label><div id="card-stay-actions"><button data-card-stay="issue" disabled>打开住客发卡 / 多房间核对</button><button data-card-stay="renew" disabled>打开续住与续卡流程</button><button data-card-stay="move" disabled>打开换房流程</button><button data-card-stay="checkout" disabled>打开退房登记</button></div><button class="button secondary" id="card-stay-board">返回完整房态图</button><p id="card-stay-status" role="status">尚未刷新。未读取实体卡或执行设备操作。</p>';
 $('connected-body').appendChild(section);
 const select=$('card-stay-room'),status=$('card-stay-status'),reload=$('card-stay-reload'),buttons=Array.from(section.querySelectorAll('[data-card-stay]'));
 let verified=[],verifiedSession=null,refreshing=false;
 const alive=()=>section.isConnected;
 function gate(){const room=verified.find(r=>String(r.roomId)===select.value);buttons.forEach(b=>b.disabled=!alive()||!room||busy||verifiedSession!==auth);}
 select.onchange=gate;
 $('card-stay-board').onclick=()=>{if(alive()&&auth&&!busy)renderRooms();};
 reload.onclick=async()=>{
  if(!alive()||!auth||busy||refreshing)return;refreshing=true;const session=auth;verified=[];verifiedSession=null;select.disabled=true;buttons.forEach(b=>b.disabled=true);reload.disabled=true;status.textContent='正在只读刷新获准房间…';
  try{const data=await api('/api/hotels/'+auth.hotelId+'/frontdesk/rooms');
   if(auth!==session||!section.isConnected)return;
   if(!data||!validRoomRows(data.items))throw Error('房态响应不完整，未开放办理入口。');
   rows=data.items;verifiedSession=session;verified=rows.filter(r=>r.state==='occupied');
   select.innerHTML='<option value="">请选择在住房间</option>'+verified.map(r=>'<option value="'+esc(String(r.roomId))+'">'+esc(r.roomNo)+'</option>').join('');
   select.disabled=false;status.textContent=verified.length?'已读取 '+verified.length+' 间在住房间。选择后打开原表单；业务保存和卡务结果分别核对。':'当前获准房间没有在住房间。请返回房态图办理入住。';
  }catch(e){if(auth===session&&section.isConnected)status.textContent=e.message||'刷新失败，未开放办理入口。';}
  finally{refreshing=false;if(auth===session&&section.isConnected){reload.disabled=false;gate();}}
 };
 buttons.forEach(button=>button.onclick=()=>{
  if(!alive()||!auth||busy||verifiedSession!==auth)return;const room=verified.find(r=>String(r.roomId)===select.value);if(!room||!rows.includes(room))return;
  const handlers={issue:打开发卡,renew:renew,move:换房,checkout:checkout};handlers[button.dataset.cardStay](room.roomId);
 });
}
for(const [group,items,show] of [['devices',devices,showDevice],['cards',cards,showCard]]){const parent=document.querySelector('[data-connected-page="'+group+'"]');if(!parent)continue;const sub=document.createElement('div');sub.className='management-subnav';sub.id=group+'-subnav';sub.hidden=true;parent.after(sub);parent.setAttribute('aria-expanded','false');parent.setAttribute('aria-controls',sub.id);items.forEach((item,i)=>{const btn=document.createElement('button');btn.type='button';btn.textContent=group==='devices'?item[1]:item[0];btn.dataset.managementChild=group==='devices'?'device-'+item[0]:'card-'+i;btn.onclick=()=>show(i);sub.appendChild(btn);});parent.onclick=()=>{if(!auth)return;sub.hidden=!sub.hidden;parent.setAttribute('aria-expanded',String(!sub.hidden));if(!sub.hidden)show(0);};}
})();







