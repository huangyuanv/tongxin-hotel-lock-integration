import {guard98} from '../R52-BC/bind51/guard98.mjs';
import {attemptSignal} from '../R52-BC/signal14/signal.mjs';
import{emitKeypressEvents}from'node:readline';
const accountValid=s=>typeof s==='string'&&s.trim().length>0&&s.length<=256&&!/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(s);
// Local TTY only. Credentials never become events, logs, arguments or network requests here.
export function readEditableLoginForm({input=process.stdin,output=process.stdout,signal}={}){
 if(!input.isTTY||!output.isTTY||typeof input.setRawMode!=='function')return Promise.reject(Error('local-tty-required'));
 return new Promise((resolve,reject)=>{
  const values=[[],[]],positions=[0,0],wasRaw=input.isRaw===true,wasFlowing=input.readableFlowing===true;let field=0,shown=true,done=false,painted=false;
  const render=()=>{if(painted)output.write('\r\x1b[2K'+('\x1b[1A\r\x1b[2K').repeat(4));const width=Math.max(20,Math.min(76,(output.columns||80)-4)),clip=s=>Array.from(s).slice(0,width).join('');
   const rows=['本机厂家登录：Tab切换；←→/Home/End定位；退格/Delete删除；Ctrl+U清空；Esc取消',
    (field===0?'> ':'  ')+'账号：'+values[0].slice(Math.max(0,positions[0]-24),positions[0]).join('')+(field===0?'│':'')+values[0].slice(positions[0]).join(''),
    (field===1?'> ':'  ')+'密码：'+(shown?values[1].slice(Math.max(0,positions[1]-24),positions[1]).join(''):'*'.repeat(Math.min(24,positions[1])))+(field===1?'│':'')+(shown?values[1].slice(positions[1]).join(''):'*'.repeat(values[1].length-positions[1])),
    field===2?'发送前确认：S发送一次；E返回编辑；C取消（不需YES）':'Enter下一步；密码按原大小写；F2本人切换显示/遮罩',
    field===2?'尚未发送；只有本页明确按S才提交。':shown?'注意：密码明文显示，请勿截图；F2隐藏。':'密码已隐藏；F2显示。'];output.write(rows.map(clip).join('\n'));painted=true;};
  const finish=(ok)=>{if(done)return;done=true;let failed=false;signal?.removeEventListener('abort',cancel);for(const[e,f]of[['keypress',key],['end',cancel],['close',cancel],['error',cancel]])input.removeListener(e,f);try{input.setRawMode(wasRaw);if(!wasFlowing)input.pause();else input.resume();}catch{failed=true}
   const result=ok?{accountName:values[0].join('').trim(),password:values[1].join(''),confirmed:true}:null;
   values[0].fill('');values[1].fill('');values[0].length=0;values[1].length=0;
   try{if(painted)output.write('\r\x1b[2K'+('\x1b[1A\r\x1b[2K').repeat(4));output.write(ok&&!failed?'本次本机输入已确认，进入一次厂家登录。\n':'本次本机输入已取消或结束，未提交登录。\n')}catch{failed=true}
   if(!ok||failed)reject(Error('local-login-input-cancelled'));else resolve(Object.freeze(result));
  };
  const cancel=()=>finish(false);
  const key=(text,k={})=>{try{
   if(k.name==='escape'||k.ctrl&&k.name==='c'){cancel();return}
   if(k.name==='f2'){shown=!shown;render();return}if(field===2){if(!k.ctrl&&!k.meta&&text?.toLowerCase()==='s'){if(accountValid(values[0].join(''))&&values[1].length>0)finish(true);return}if(text?.toLowerCase()==='e'){field=0;render()}else if(text?.toLowerCase()==='c')cancel();return}
   
   if(k.name==='tab'){field=field===0?1:0;render();return}
   if(k.name==='return'||k.name==='enter'){if(field===0){if(!accountValid(values[0].join('')))return;field=1}else{if(!values[1].length)return;field=2}render();return}
   const v=values[field];let p=positions[field];
   if(k.ctrl&&k.name==='u'){v.fill('');v.length=0;p=0}
   else if(k.name==='left')p=Math.max(0,p-1);else if(k.name==='right')p=Math.min(v.length,p+1);else if(k.name==='home')p=0;else if(k.name==='end')p=v.length;
   else if(k.name==='backspace'){if(p>0){v.splice(p-1,1);p--}}else if(k.name==='delete')v.splice(p,1);
   else if(!k.ctrl&&!k.meta&&typeof text==='string'&&!/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(text)){const chars=Array.from(text);if(v.length+chars.length>(field===0?256:4096))return;v.splice(p,0,...chars);p+=chars.length}
   positions[field]=p;render();
  }catch{cancel()}};
  try{if(signal?.aborted){cancel();return}signal?.addEventListener('abort',cancel,{once:true});for(const[e,f]of[['end',cancel],['close',cancel],['error',cancel]])input.on(e,f);emitKeypressEvents(input);input.setRawMode(true);input.on('keypress',key);input.resume();render();if(input.destroyed||input.readableEnded)cancel()}catch{cancel()}
 });
}
// Invoked only after explicit original-page login click. No construction side effects.
export function createEditableMaskedIssuerLogin({input=process.stdin,output=process.stdout,signal,readForm=readEditableLoginForm,onSafeStage=()=>{},clock=Date.now}={}){
 let busy=false;const safe=(stage,reason)=>{try{onSafeStage(Object.freeze({stage,reason}))}catch{}};
 const lifetime=signal;
 return async(host,assertCurrent,requestSignal)=>{
  const signal=attemptSignal(lifetime,requestSignal);
  if(busy||!input.isTTY||!output.isTTY||typeof host?.authenticate!=='function'||typeof assertCurrent!=='function')throw Error('local-login-ports-required');busy=true;let privateInput=null;
  const manual=new AbortController(),combined=signal?AbortSignal.any([manual.signal,signal]):manual.signal;let timedOut=false;const timer=setTimeout(()=>{timedOut=true;manual.abort()},540000);
  try{if(combined.aborted)throw Error();await assertCurrent();if(combined.aborted)throw Error();safe('editing','started');privateInput=await guard98(readForm,{input,output,signal:combined});if(combined.aborted||!privateInput||Object.getPrototypeOf(privateInput)!==Object.prototype||Reflect.ownKeys(privateInput).length!==3||!['accountName','password','confirmed'].every(k=>Object.hasOwn(privateInput,k)&&Object.hasOwn(Object.getOwnPropertyDescriptor(privateInput,k),'value'))||privateInput.confirmed!==true||!accountValid(privateInput.accountName)||typeof privateInput.password!=='string'||!privateInput.password.length)throw Error();
   clearTimeout(timer);await assertCurrent();if(combined.aborted)throw Error();const controller=new AbortController(),abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});const authTimer=setTimeout(abort,8000);
   try{safe('authenticating','started');if(signal?.aborted)controller.abort();if(controller.signal.aborted)throw Error();const result=await host.authenticate({accountName:privateInput.accountName,password:privateInput.password},{signal:controller.signal});const now=clock();if(controller.signal.aborted||signal?.aborted||result?.authenticated!==true||!Number.isSafeInteger(result.expiresAt)||!Number.isSafeInteger(now)||result.expiresAt<=now)throw Error();safe('authenticated','completed');return Object.freeze({authenticated:true,expiresAt:result.expiresAt})}
   finally{clearTimeout(authTimer);signal?.removeEventListener('abort',abort)}
  }catch{safe('input-ended',timedOut?'manual-input-timeout':'not-completed-no-retry');throw Error('manufacturer-login-not-completed')}
  finally{clearTimeout(timer);manual.abort();privateInput=null;busy=false}
 };
}
