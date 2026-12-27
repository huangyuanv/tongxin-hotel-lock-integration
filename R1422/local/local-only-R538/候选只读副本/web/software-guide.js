/* 就地 AI 知识条目渲染（总单第 16 项）。
 *
 * 这一页做的唯一一件事：把服务端已整理的条目**原样**摊给操作员看。
 * 三件刻意不做：
 *  1) 不猜。没有条目就写「这一页还没有已整理的知识条目」，不临时编一段解释；
 *  2) 不诊断。没有模型、没有读本机 / 发卡器 / 门锁 / 数据库，抬头原话写清（notice 由服务端给）；
 *  3) 不降级。读不到条目时**不回退到写死文案** —— 两套口径同时存在，谁也说不清哪句算数；
 *     但也**不硬把原因说死**：/guide 的 404 既可能是版本旧，也可能是路径或租户不匹配，
 *     所以只说「没找到知识条目接口，可能是版本或访问路径不匹配，请管理员核对」。
 *     （初版把 404 一律写成「服务端还是旧构建」，Codex 审核指出与 G12 跨租户 404 矛盾，已改。）
 *
 * 为什么单独成文件而不是并进 software-connection.js：
 * 条目渲染与业务页面是两件事，混在一起会让「业务口径」和「帮助口径」互相污染。
 */
const 指导={
  已载:false, 载入中:null, 错误:'',
  抬头:null,   /* GUIDE_NOTICE */
  级别:[],     /* [{code,label,meaning}] */
  页面:[],     /* [{code,label}] */
  条目:[],     /* GuideEntry[] */
  /* 会话代次：退出 / 换会话时 +1。旧会话发出的请求回来时代次已经不相等，
     既不能回填缓存，也不能弹窗或填内联容器 —— 否则上一个人的帮助会出现在下一个人的屏幕上。 */
  代次:0,
};

function 指导清空(){
  指导.代次+=1;
  指导.已载=false;指导.载入中=null;指导.错误='';
  指导.抬头=null;指导.级别=[];指导.页面=[];指导.条目=[];
}

/* 一次会话只取一次：条目是静态规则，不随房态变化。
   取失败不缓存失败态 —— 网络抖一下不该让这一整轮都点不开 AI。 */
async function 取指导(){
  if(指导.已载)return 指导;
  if(指导.载入中)return 指导.载入中;
  if(!auth)throw Error('尚未登录，读不到知识条目。');
  const 本代=指导.代次;
  指导.载入中=(async()=>{
    const 数据=await api('/api/hotels/'+auth.hotelId+'/guide');
    /* 回来的路上已经退出或换了会话：丢弃，不写缓存。 */
    if(本代!==指导.代次){const 错=Error('会话已切换，这次读到的知识条目已丢弃。');错.已过期=true;throw 错;}
    if(!数据||!Array.isArray(数据.items)||!Array.isArray(数据.levels)||!数据.notice
      ||数据.items.some(e=>!e||typeof e.id!=='string'||typeof e.title!=='string'||typeof e.level!=='string'
        ||!e.entry||!Array.isArray(e.entry.pages)||!Array.isArray(e.checks)
        ||e.checks.some(c=>!c||typeof c.text!=='string'||typeof c.checkKind!=='string'))){
      throw Error('知识条目响应不完整，未更新显示。');
    }
    指导.抬头=数据.notice;指导.级别=数据.levels;指导.页面=Array.isArray(数据.pages)?数据.pages:[];
    指导.条目=数据.items;指导.已载=true;指导.错误='';
    return 指导;
  })();
  try{
    return await 指导.载入中;
  }catch(e){
    /* 只写自己这一代的错误：旧请求失败不能把错误盖到新会话头上。 */
    if(本代===指导.代次)指导.错误=e.message;
    throw e;
  }finally{
    /* 只清自己这一代的「进行中」标记。
       不加这个判断的话：旧请求结束会把新会话**正在进行的**请求标记清掉，
       于是一次点击可能重复发请求，错误也会被旧请求覆盖（Codex 第二轮审第三点）。 */
    if(本代===指导.代次)指导.载入中=null;
  }
}

function 级别说明(码){
  const 中=指导.级别.find(l=>l.code===码);
  return 中?中:{code:码,label:'级别未知',meaning:'这条条目的验证级别没有读到，按「待核实」对待。'};
}
function 级别样式(码){
  return 码==='field_card'?'guide-lv-ok':码==='test_db'?'guide-lv-db':码==='demo'?'guide-lv-demo':'guide-lv-pending';
}

/* 抬头横幅：这四句是「不是模型诊断」的唯一来源，全部取自服务端 notice。 */
function 指导抬头(){
  const n=指导.抬头||{};
  return '<div class="guide-banner" role="note">'
    +'<p><b>'+esc(n.headline||'这是已整理的规则指引，不是模型诊断')+'</b></p>'
    +'<p>'+esc(n.certainty||'没有调用模型，没有自动读取本机或设备，也不会替你维修。')+'</p>'
    +'<p class="guide-banner-foot">'+esc(n.noScoring||'访问帮助会保留操作审计；访问次数不得用于员工考核或评分。')+' '+esc(n.noPrivilege||'指导不改动你的权限。')+'</p>'
    +'</div>';
}

function 列表(items,cls){
  return '<ul'+(cls?' class="'+cls+'"':'')+'>'+items.map(t=>'<li>'+esc(t)+'</li>').join('')+'</ul>';
}

/* 一条条目的正文。紧凑模式只留「先做什么 / 怎么确认 / 级别 / 交给谁 / 不要做」，
   用于表单里内联展开（弹窗里再开弹窗会把正在填的表单挤掉）。 */
function 条目HTML(e,紧凑){
  const 级=级别说明(e.level);
  const 步骤=e.steps||{};
  let h='<section class="guide-entry" data-guide-id="'+esc(e.id)+'">';
  /* 标题必须画出来：这一页只有一条条目时没有下拉框，不写标题操作员就不知道自己在看哪一条。 */
  h+='<p class="guide-title">'+esc(e.title)+'</p>';
  h+='<p class="guide-where">入口：<b>'+esc(e.entry.where)+'</b><br>当前步骤：'+esc(e.entry.step)+'</p>';
  if(!紧凑){
    h+='<p class="guide-sub">你看到的是这些现象吗：</p>'+列表(e.symptoms||[]);
  }
  /* 检查项现在是 {checkKind,text}：渲染只取 text，写操作那几步在正文里标出来，
     让人一眼看出「哪一步只是看、哪一步会动东西」。 */
  const 检查=e.checks||[];
  const 首条=检查[0];
  h+='<h3 class="guide-h">先做这一件事</h3><p>'+esc(首条?首条.text:'')+'</p>';
  if(检查.length>1){
    h+='<details class="guide-more"'+(紧凑?'':' open')+'><summary>还没解决，按这个顺序继续查（'+(检查.length-1)+' 步）</summary>'
      +'<ol>'+检查.slice(1).map(c=>'<li>'+esc(c.text)+(c.checkKind==='write'?'<span class="guide-write-tag">会改动数据</span>':'')+'</li>').join('')+'</ol></details>';
  }
  h+='<h3 class="guide-h">怎么处理</h3><dl class="guide-steps">'
    +'<div><dt>前置条件</dt><dd>'+esc(步骤.precondition||'')+'</dd></div>'
    +'<div><dt>怎么做 / 有什么影响</dt><dd>'+esc(步骤.action||'')+'</dd></div>'
    +'<div><dt>中途取消</dt><dd>'+esc(步骤.ifCancel||'')+'</dd></div>'
    +'<div><dt>失败</dt><dd>'+esc(步骤.ifFail||'')+'</dd></div>'
    +'<div><dt>结果不明</dt><dd>'+esc(步骤.ifUncertain||'')+'</dd></div>'
    +'</dl>';
  h+='<h3 class="guide-h">怎么算做成了</h3><p>'+esc(e.doneEvidence||'')+'</p>';
  h+='<h3 class="guide-h">这条的验证级别</h3>'
    +'<p><span class="guide-lv '+级别样式(e.level)+'">'+esc(级.label)+'</span></p>'
    +'<p class="guide-sub">'+esc(级.meaning||'')+'</p>'
    +(e.levelNote?'<p class="guide-lv-note">'+esc(e.levelNote)+'</p>':'');
  if(!紧凑){
    h+='<h3 class="guide-h">适用条件</h3><dl class="guide-steps">'
      +'<div><dt>适用层</dt><dd>'+esc(e.applies.layer)+'</dd></div>'
      +'<div><dt>范围</dt><dd>'+esc(e.applies.scope)+'</dd></div>'
      +'<div><dt>未知</dt><dd>'+esc(e.applies.unknown)+'</dd></div>'
      +'</dl>';
    h+='<h3 class="guide-h">验证证据</h3>'+列表(e.evidence||[]);
  }
  if(e.blocked)h+='<p class="guide-blocked"><b>已知不可用</b>：'+esc(e.blocked)+'</p>';
  h+='<h3 class="guide-h">什么时候别自己弄了</h3>'
    +'<p>'+esc(e.handover.when)+'</p><p>交给：<b>'+esc(e.handover.to)+'</b></p>'
    +'<p>带上（不要带密码）：'+esc(e.handover.carry)+'</p>';
  h+='<h3 class="guide-h">不要做</h3>'+列表(e.never||[],'guide-never');
  h+='</section>';
  return h;
}

/* 失败说明是**纯文本**：调用方一律 esc() 再插入，所以这里不许带标签。
   （初版这里返回了 <b>…</b>，被 esc() 转义后标签原样显示 —— Codex 审核抓到的真实缺陷。） */
function 指导失败说明(e){
  if(e&&e.已过期)return '会话已切换，这次读到的知识条目已丢弃。';
  if(e&&e.已拒绝)return e.message;
  const 文=String((e&&e.message)||'');
  /* 404 不能说死成「版本旧」：跨租户 / 路径不匹配也返回 404（G12 已证）。
     只有拿到版本能力证据才能断定是旧构建，这里只说「没找到 + 请管理员核对」。 */
  if(/HTTP 404/.test(文)||/尚未开放|not_found/i.test(文)){
    return '没有找到知识条目接口。可能是服务端版本不包含它，也可能是当前访问路径不对；'
      +'这不代表没有指导内容，只是这一版读不到已整理的条目。请管理员核对版本与配置后再点 AI。';
  }
  if(/HTTP 403/.test(文))return '当前账号没有读取知识条目的权限，本次没有显示任何条目。';
  return 文+'（只读请求，没有改变任何数据）';
}

/* 弹窗形态：房态房间、套房、设备、卡片、员工、报表、设置、客房管理都用它。 */
async function 就地指导(标题,页,首选){
  const 本代=指导.代次;
  let 集;
  try{
    const 档=await 取指导();
    集=档.条目.filter(e=>(e.entry.pages||[]).includes(页));
  }catch(e){
    /* 等待期间退出或换了会话：不弹窗（否则上一个人的帮助会出现在下一个人的屏幕上）。 */
    if(本代!==指导.代次)return;
    dialog('AI · '+标题,'<p role="alert">'+esc(指导失败说明(e))+'</p>'
      +'<p class="dialog-note">未调用模型，没有读取本机、设备或数据库。</p>','关闭',close);
    return;
  }
  if(本代!==指导.代次)return;
  if(!集.length){
    dialog('AI · '+标题,'<p>这一页还没有已整理的知识条目。</p>'
      +'<p class="dialog-note">没有条目时不临时编解释。需要什么就按现有流程问负责人。</p>','关闭',close);
    return;
  }
  const 选中=集.find(e=>e.id===首选)||集[0];
  const 选单=集.length>1
    ?'<label class="guide-pick-wrap"><span>换个现象看</span><select id="guide-pick">'
      +集.map(e=>'<option value="'+esc(e.id)+'"'+(e.id===选中.id?' selected':'')+'>'+esc(e.title)+'</option>').join('')
      +'</select></label>'
    :'';
  dialog('AI · '+标题,指导抬头()+选单+'<div id="guide-body">'+条目HTML(选中)+'</div>','关闭',close);
  const 框=$('guide-pick');
  if(框)框.onchange=()=>{
    const e=集.find(x=>x.id===框.value)||集[0];
    const 体=$('guide-body');if(体)体.innerHTML=条目HTML(e);
  };
}

/* 内联形态：只在「弹窗里再开弹窗会把表单挤掉」的地方用（新增客房、编辑客房）。
   同一按钮第二次点击只做展开收起，不重复请求。
   失败时**不**记「已填」：否则第一次网络抖动就把这一处永久变成收起/展开，
   操作员再也点不出内容（Codex 审第六处）。 */
function 挂内联指导(按钮id,容器id,页,首选){
  const 钮=$(按钮id),容器=$(容器id);
  if(!钮||!容器)return;
  钮.onclick=async()=>{
    if(容器.dataset.已填==='1'){容器.hidden=!容器.hidden;return;}
    const 本代=指导.代次;
    钮.disabled=true;
    try{
      const 档=await 取指导();
      if(本代!==指导.代次)return;           /* 会话已切换：不往旧容器里填 */
      const 集=档.条目.filter(e=>(e.entry.pages||[]).includes(页));
      if(!集.length){容器.innerHTML='<p>这一页还没有已整理的知识条目。</p>';}
      else{
        const 选中=集.find(e=>e.id===首选)||集[0];
        容器.innerHTML=指导抬头()+条目HTML(选中,true);
      }
      容器.dataset.已填='1';容器.hidden=false;
    }catch(e){
      if(本代!==指导.代次)return;
      容器.innerHTML='<p role="alert">'+esc(指导失败说明(e))+'</p>';
      /* 关键：不设 已填，下一次点击会重新请求。 */
      delete 容器.dataset.已填;
      容器.hidden=false;
    }finally{钮.disabled=false;}
  };
}
