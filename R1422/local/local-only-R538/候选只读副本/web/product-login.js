// Runs after the original product controllers; retains their business functions and in-memory auth.
'use strict';
globalThis.当前卡务厂商='tongxin';
document.title='AI酒店管理系统 · 同欣业务接入';
document.querySelector('.demo-banner').textContent='同欣业务接入 · 员工登录沿用原系统；未配置的卡务操作不可执行';
const productLogin=$('connection-form');
let productReady=false,queryOnlyMode=false;
document.querySelector('.hotel-switch strong').textContent='远为电子有限公司';
document.querySelector('.hotel-switch small').textContent='A栋 · 同欣业务接入';
document.querySelector('.profile small').textContent='本酒店员工';
document.querySelector('.preview-pill').textContent='业务接入待就绪';
document.querySelector('.date').textContent='当前酒店独立数据库';
$('connection-submit').disabled=true;
loginReady52=()=>productReady===true;const originalProductClearSession=clearSession;
clearSession=function(){let failure52;try{originalProductClearSession();}catch{failure52='base-cleanup';}try{document.querySelector('.preview-pill').textContent=productReady?'业务就绪 · 待员工登录':'业务接入待就绪';filter='all';$('product-change-password')?.remove();productLogin.hidden=false;productLogin.elements.hotelCode.value='YUANWEI_LOCAL_20261124';}catch{failure52??='product-cleanup';}if(failure52)throw Error(failure52);};
fetch('/api/product/readiness',{cache:'no-store',redirect:'error'}).then(async response=>{if(response.status!==200)throw Error();const readiness=await response.json();
 同欣入口=同欣入口判定(readiness);
 queryOnlyMode=readiness.bindingOnly===true;productReady=readiness.ready===true;document.querySelector('.preview-pill').textContent=productReady?(auth?'员工已登录':'业务就绪 · 待员工登录'):'业务接入待就绪';$('connection-submit').disabled=!productReady;$('connection-login-status').textContent=productReady?('员工可登录。'+(同欣入口提示()||'发卡仍需单独核对权限。')):`业务尚未启用：还缺${readiness.missingTables?.length??'必要'}项数据表或结构。当前不用输入密码。`;}).catch(()=>{document.querySelector('.preview-pill').textContent='业务就绪未核实';$('connection-login-status').textContent='业务就绪状态读取失败，当前不用输入密码。';});
productLogin.elements.hotelCode.value='YUANWEI_LOCAL_20261124';productLogin.elements.hotelCode.readOnly=true;
productLogin.elements.staffNo.value='';
$('connection-login').querySelector('p').textContent='使用本酒店员工账号登录；厂家接口账号不能替代员工账号。';
async function enterProduct(){
 const owner=auth;
 同欣入口='unknown';
 if(!await 复核同欣入口(()=>auth===owner)||auth!==owner)return;
 document.querySelector('.preview-pill').textContent='员工已登录';续卡=null;发卡=null;待核实卡=new Map();productLogin.reset();productLogin.elements.hotelCode.value='YUANWEI_LOCAL_20261124';$('connection-login').hidden=true;$('connected-work').hidden=false;document.querySelector('.profile strong').textContent=auth.staffName||auth.staffNo;await load();}
function firstPasswordChange(){
 $('product-change-password')?.remove();
 productLogin.hidden=true;
 const form=document.createElement('form');form.id='product-change-password';if(!queryOnlyMode)form.innerHTML='<h2>首次登录，请设置自己的密码</h2><p>完成前不能办理业务。</p><label>当前密码<input name="currentPassword" type="password" autocomplete="current-password" required></label><label>新密码<input name="newPassword" type="password" autocomplete="new-password" minlength="8" required></label><label>再次输入新密码<input name="repeatPassword" type="password" autocomplete="new-password" required></label><button class="button primary">保存新密码</button><button type="button" id="product-cancel-password" class="button secondary">取消并退出</button><p role="status"></p>';
 if(queryOnlyMode)form.innerHTML='<h2>此账号需要先修改密码</h2><p>当前为查询专用模式。此模式不支持首次改密。请退出并联系酒店管理员，完成改密后再查询。</p><button type="button" id="product-cancel-password" class="button secondary">退出</button>';
 $('connection-login').appendChild(form);
 $('product-cancel-password').onclick=async()=>{if(busy)return;const identity=auth,owner={kind:'cancel-password'},button=$('product-cancel-password');busy=owner;try{button.disabled=true;const current=()=>auth===identity&&$('product-change-password')===form&&form.isConnected&&busy===owner;try{if(identity)await api('/api/auth/logout',{});}catch{}finally{if(current()){let failed52=false;try{clearSession();}catch{failed52=true;}if(auth!==null)throw Error("identity-not-cleared");productLogin.reset();productLogin.hidden=false;productLogin.elements.hotelCode.value='YUANWEI_LOCAL_20261124';$('connection-login').hidden=false;$('connected-work').hidden=true;$('connection-login-status').textContent=failed52?'本机登录已清除，页面清理异常，请刷新。':'已退出，请重新登录。';} } }finally{if(busy===owner){busy=false;if($('product-cancel-password')===button)button.disabled=false;}}};
 if(queryOnlyMode){form.onsubmit=event=>event.preventDefault();return;}
 form.onsubmit=async event=>{event.preventDefault();if(busy||!auth||$('product-change-password')!==form||!form.isConnected)return;let passwordConfirmed=false;const workNode=$('connected-work'),loadStatus=$('connected-status');const identity=auth,owner={kind:'change-password'},status=form.querySelector('[role=status]'),button=form.querySelector('button');const current=()=>auth===identity&&$('product-change-password')===form&&form.isConnected&&busy===owner;if(form.elements.newPassword.value!==form.elements.repeatPassword.value){status.textContent='两次新密码不一致。';return;}busy=owner;button.disabled=true;
  try{await api('/api/auth/change-password',{currentPassword:form.elements.currentPassword.value,newPassword:form.elements.newPassword.value});if(!current())return;passwordConfirmed=true;form.reset();form.remove();sessionEpoch52=Symbol();identity.mustChangePassword=false;await enterProduct();}
  catch(error){if(passwordConfirmed){if(auth===identity&&busy===owner&&$('connected-work')===workNode&&$('connected-status')===loadStatus)loadStatus.textContent='密码请求已确认，房态读取未完成，请手动刷新房态；不要重复提交改密。';return;}if(!current())return;form.reset();status.textContent='未取得可信改密结果，请核对当前账号状态后再操作。';}
  finally{if(busy===owner){busy=false;if($('product-change-password')===form)button.disabled=false;}}
 };
}
productLogin.onsubmit=async event=>{
 event.preventDefault();if(busy||!productReady||auth)return;
 const initialIdentity=auth,button=$('connection-submit'),status=$('connection-login-status'),owner=Object.freeze({kind:'product-login'});let accepted=null,values;
 busy=owner;button.disabled=true;status.textContent='正在登录…';
 const current=()=>auth===(accepted||initialIdentity)&&$('connection-form')===productLogin&&$('connection-submit')===button&&$('connection-login-status')===status&&busy===owner;
 try{
  values=Object.fromEntries(new FormData(productLogin));const candidate=await api('/api/auth/login',values);
  if(!current())return;
  productLogin.elements.password.value='';
  if(!candidate||typeof candidate.token!=='string'||!candidate.token||!Number.isSafeInteger(candidate.hotelId)||candidate.hotelId<=0)throw Error('员工会话未确认。');
  sessionEpoch52=Symbol();accepted=candidate;auth=candidate;
  if(candidate.mustChangePassword){status.textContent='请先完成首次改密。';firstPasswordChange();}
  else await enterProduct();
 }catch(error){if(current()){productLogin.elements.password.value='';status.textContent='登录或房态加载未完成，请核对原员工账号及连接后手动重试。';}}
 finally{
  if(values&&Object.hasOwn(values,'password'))values.password='';
  if(current())button.disabled=!productReady;
  if(busy===owner)busy=false;
 }
};

// 原控制器沿用测试样稿结构；正式入口只修正文案，不改变鉴权或执行能力。
function applyProductionContextCopy(){
 const copies=[
  ['#connected-work .page-title p','按当前员工权限显示本酒店房态；办理后刷新核对结果。'],
  ['#preview-dialog .tiny-label','操作核对'],
  ['.hotel-switch .hotel-symbol','店'],
  ['.profile .avatar','员']
 ];
 for(const [selector,text] of copies){const node=document.querySelector(selector);if(node)node.textContent=text;}
 const date=document.querySelector('.date');
 if(date)date.textContent=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'long'}).format(new Date());
}
applyProductionContextCopy();