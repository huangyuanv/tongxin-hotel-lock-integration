/* 客房管理：真实只读房间台账。在 software-connection 之后加载，复用其 $/esc/api/auth/busy/dialog/close 与权限。
   不引入制卡、门锁或厂商接口；只读取获准房间，不显示住客或卡号。 */
(function(){
  'use strict';
  const names={unknown:'待核对',available:'可售',occupied:'在住',dirty:'待清洁',maintenance:'维修',disabled:'停用'};
  /* 批量建档的「请求—回执—台账」一致性判定，抽成纯函数以便直接构造反例单测。
     为什么不能只判数量相等：回执 `created:[101,101]`、请求 `[101,102]`、台账只有 101 时，
     数量都是 2、两个回执元素也都能在台账里找到 —— 会误报「逐条核对到」，而 102 根本没建。
     判据（全部满足才算通过）：
       1) 请求自身无重号；2) 回执自身无重号；3) count 是合法非负整数；
       4) count === 请求数 === 回执条数；5) 回执房号集合 === 请求房号集合。 */
  function 批量回执判定(请求房号,回执){
    const 请求=Array.isArray(请求房号)?请求房号.map(x=>String(x)):[];
    const 请求集=new Set(请求);
    const 条数=Number(回执&&回执.count);
    const 已建=Array.isArray(回执&&回执.created)?回执.created:[];
    const 房号=已建.map(c=>String(c&&c.roomNo));
    const 房号集=new Set(房号);
    const 因=[];
    if(请求集.size!==请求.length)因.push('请求房号自身有重复');
    if(房号集.size!==房号.length)因.push('回执房号自身有重复');
    if(!Number.isSafeInteger(条数)||条数<0)因.push('回执 count 不是合法非负整数');
    if(条数!==请求.length)因.push(`count=${条数} 与请求 ${请求.length} 间不一致`);
    if(条数!==房号.length)因.push(`count=${条数} 与 created ${房号.length} 条不一致`);
    const 多余=房号.filter(x=>!请求集.has(x));
    const 缺=(请求.length===请求集.size?请求:[]).filter(x=>!房号集.has(x));
    if(多余.length)因.push('回执含请求外房号 '+多余.join('、'));
    if(缺.length)因.push('回执缺房号 '+缺.join('、'));
    return {ok:因.length===0, 原因:因};
  }
  function showRoomDirectory(items){
    标记导航('room-settings');
    $('connected-title').textContent='客房管理';
    $('breadcrumb').textContent='客房管理';
    const buildings=[...new Set(items.map(r=>r.buildingName).filter(v=>v))].sort();
    const floors=[...new Set(items.map(r=>r.floorName).filter(v=>v))].sort();
    const render=()=>{
      const q=($('rd-room').value||'').trim();
      const b=($('rd-building').value||'');
      const f=($('rd-floor').value||'');
      const visible=items.filter(r=>(!q||r.roomNo.includes(q))&&(!b||r.buildingName===b)&&(!f||r.floorName===f));
      $('rd-count').textContent='当前显示 '+visible.length+' / '+items.length+' 间获准客房';
      $('rd-table').innerHTML=
        '<table class="staff-table"><thead><tr><th>房号</th><th>楼栋</th><th>楼层</th><th>房型</th><th>状态</th><th>操作</th></tr></thead><tbody>'+
        visible.map(r=>'<tr><td>'+esc(r.roomNo)+'</td><td>'+esc(r.buildingName||'未设置')+'</td><td>'+esc(r.floorName||'未设置')+'</td><td>'+esc(r.roomType||'未设置')+'</td><td>'+esc(names[r.state]||'待核对')+'</td><td><button type="button" class="button secondary rd-detail" data-room-id="'+esc(String(r.roomId))+'">资料详情</button> <button type="button" class="button secondary rd-edit" data-room-id="'+esc(String(r.roomId))+'">编辑</button> <button type="button" class="button secondary rd-business" data-room-id="'+esc(String(r.roomId))+'">房态办理</button></td></tr>').join('')+
        '</tbody></table>'+(visible.length?'':'<p>没有符合条件的房间。请清除房号与楼栋 / 楼层筛选后，点“只读刷新”重新核对。</p>');
      document.querySelectorAll('.rd-detail').forEach(btn=>{btn.onclick=()=>openRoomDetails(Number(btn.dataset.roomId),items);});
      document.querySelectorAll('.rd-business').forEach(btn=>{btn.onclick=()=>openRoomBusiness(Number(btn.dataset.roomId));});
      document.querySelectorAll('.rd-edit').forEach(btn=>{btn.onclick=()=>openEditRoomDialog(Number(btn.dataset.roomId));});
    };
    $('connected-body').innerHTML=
      '<section class="surface" style="padding:24px"><h2>客房台账与资料完整度</h2>'+
      '<p>来源：原业务接口返回的房间台账。仅显示当前账号获准房间；不显示住客或卡号。楼栋 / 楼层 / 房型未设置时如实标“未设置”，不捏造绑定、电量或信号。</p>'+
      '<div class="ui-summary">'+[['获准客房',items.length],['在住',items.filter(r=>r.state==='occupied').length],['待清洁',items.filter(r=>r.state==='dirty').length],['资料待补',items.filter(r=>!r.buildingName||!r.floorName||!r.roomType).length]].map(([k,v])=>'<article><small>'+k+'</small><strong>'+v+'</strong></article>').join('')+'</div><div class="bulk-tools">'+
        '<label>房号<input id="rd-room" placeholder="输入房号"></label>'+
        '<label>楼栋<select id="rd-building"><option value="">全部楼栋</option>'+buildings.map(v=>'<option value="'+esc(v)+'">'+esc(v)+'</option>').join('')+'</select></label>'+
        '<label>楼层<select id="rd-floor"><option value="">全部楼层</option>'+floors.map(v=>'<option value="'+esc(v)+'">'+esc(v)+'</option>').join('')+'</select></label>'+
        '<button class="button secondary" id="rd-refresh">只读刷新</button>'+
      '</div>'+
      '<p id="rd-stale" role="alert" class="dialog-note" style="color:#b00020;font-weight:600"></p>'+
      '<p id="rd-count" aria-live="polite"></p><div id="rd-table"></div>'+
      '<p class="dialog-note">新增与编辑需客房设置权限；批量建档按「楼层号 + 两位尾号」生成，必须先预览再保存；建档与修改不代表可开门。</p>'+
      '</section>';
    const addBtn=document.createElement('button');
    addBtn.className='button primary';addBtn.textContent='新增客房';addBtn.setAttribute('aria-label','新增客房建档');
    $('rd-refresh').after(addBtn);addBtn.onclick=openNewRoomDialog;
    const bulkBtn=document.createElement('button');
    bulkBtn.className='button secondary';bulkBtn.textContent='批量建档';bulkBtn.setAttribute('aria-label','按楼层与尾号批量建档');
    addBtn.after(bulkBtn);bulkBtn.onclick=openBulkRoomDialog;
    const ai=document.createElement('button');
    ai.className='button secondary';ai.textContent='AI';ai.setAttribute('aria-label','房间台账AI帮助');
    addBtn.after(ai);
    /* 台账规则只在知识条目里写一份；这一页不再自留一段并列文案。 */
    ai.onclick=()=>{打开指导('客房管理','room-settings');};
    $('rd-room').oninput=render;
    $('rd-building').onchange=render;
    $('rd-floor').onchange=render;
    $('rd-refresh').onclick=loadRoomDirectory;
    render();
  }
  async function openRoomBusiness(roomId){
    const identity=auth,page=$('rd-table'),status=$('connected-status');
    if(!identity||busy||!page?.isConnected||!status||!Number.isSafeInteger(roomId)||roomId<1)return;
    const current=()=>auth===identity&&$('rd-table')===page&&page.isConnected&&$('connected-status')===status;
    const owner=Object.freeze({kind:'room-directory-open-business'});busy=owner;
    status.textContent='正在只读核对房间与当前员工授权范围…';
    try{
      const data=await api('/api/hotels/'+identity.hotelId+'/frontdesk/rooms');
      if(busy!==owner||!current())return;
      if(!data||!validRoomRows(data.items))throw Error('invalid-business-room-ledger');
      const found=data.items.filter(r=>r.roomId===roomId);
      if(found.length!==1){status.textContent='当前授权台账未唯一找到这间房；请刷新客房管理核对。未打开业务表单，也未修改数据。';return;}
      rows=data.items;staleMsg='';filter='all';buildingFilter='';floorFilter='';roomTypeFilter='';selected=found[0].roomNo;
      // Release our own navigation lock before original room buttons are drawn.
      busy=false;renderRooms();
      $('connected-status').textContent='已定位房间 '+found[0].roomNo+'。请使用房卡下方原业务按钮；本次只读核对，尚未办理业务或操作实体卡。';
      document.querySelector('[data-db-detail="'+roomId+'"]')?.focus();
    }catch(e){if(busy===owner&&current())status.textContent='房态办理入口未取得可信台账，请稍后只读重试；未修改业务或操作实体卡。';}
    finally{if(busy===owner)busy=false;}
  }
  async function loadRoomDirectory(){
    const identity=auth,body=$('connected-body'),anchor=body?.firstElementChild,status=$('connected-status');
    if(!identity||busy||!body||!status)return;
    const sequence=(loadRoomDirectory.sequence||0)+1;loadRoomDirectory.sequence=sequence;
    const current=()=>auth===identity&&$('connected-body')===body&&body.isConnected&&body.firstElementChild===anchor&&$('connected-status')===status&&loadRoomDirectory.sequence===sequence;
    const owner=Object.freeze({kind:'room-directory-read'});busy=owner;
    try{
      const data=await api('/api/hotels/'+identity.hotelId+'/frontdesk/rooms');
      if(busy!==owner||!current())return;
      if(!data||!validRoomRows(data.items))throw Error('invalid_room_ledger');
      rows=data.items;staleMsg='';showRoomDirectory(data.items);
      status.textContent='已从原业务接口读取 '+data.items.length+' 间获准房间（只读台账）。新增与编辑需设置权限；批量建档需先预览再保存。';
    }catch(error){
      if(busy!==owner||!current())return;
      const stale=document.getElementById('rd-stale');
      if(stale)stale.textContent='读取失败，当前显示上次读取的台账，可能不是最新；请稍后只读刷新。';
      else{
        body.innerHTML='<section class="surface" style="padding:24px"><h2>客房台账加载失败</h2><p role="alert">未取得有效台账，请核对原会话与查询权限后只读重试。</p><button class="button secondary" id="rd-retry">只读重试</button></section>';
        $('rd-retry').onclick=loadRoomDirectory;$('connected-title').textContent='客房管理';$('breadcrumb').textContent='客房管理';
      }
      status.textContent='客房台账读取失败，无结果不代表没有客房；未修改任何房间。';
    }finally{if(busy===owner)busy=false;}
  }

  /* ===== 批量建档：先生成清单 → 服务端逐项核对 → 一次性写入 =====
     分区很关键：界面只负责「按规则列出几十间」，服务端负责「重号/楼层不存在一律整批不建」。
     两边都判，但判的东西不同 —— 界面判规则，服务端判事实（库里到底有没有这间）。 */
  let bulkForm=null;
  function 生成批量清单(floors,楼栋,层从,层到,号从,号到,跳过串){
    const 跳过=new Set();
    for(const part of String(跳过串||'').split(/[,，\s]+/)){
      if(!part)continue;
      if(!/^[0-9]{1,2}$/.test(part))throw Error('额外跳过尾号只能是 1-99 的两位数字，用逗号分隔。');
      跳过.add(Number(part));
    }
    if(!(层从>=1&&层到>=层从&&层到<=99))throw Error('楼层范围不对：结束楼层要不小于起始楼层，且不超过 99。');
    if(!(号从>=1&&号到>=号从&&号到<=99))throw Error('尾号范围不对：结束尾号要不小于起始尾号，且不超过 99。');
    const 本栋=floors.filter(f=>(f.buildingName||'未设置')===楼栋);
    const 项=[],缺层=[];
    for(let lv=层从;lv<=层到;lv++){
      if(String(lv).includes('4'))continue;
      const 层=本栋.find(f=>Number(f.levelNo)===lv)||null;
      for(let sfx=号从;sfx<=号到;sfx++){
        if(String(sfx).includes('4')||跳过.has(sfx))continue;
        const roomNo=String(lv)+String(sfx).padStart(2,'0');
        if(roomNo.includes('4'))continue;
        if(层===null){if(!缺层.includes(lv))缺层.push(lv);continue;}
        项.push({floorId:层.floorId,roomNo});
      }
    }
    return {项,缺层};
  }
  async function openBulkRoomDialog(){
    if(!auth||busy)return;
    const identity=auth,page=$('rd-table'),dialogBody=$('dialog-body'),openingAnchor=dialogBody.firstElementChild;
    const opening=()=>auth===identity&&$('rd-table')===page&&page?.isConnected&&$('dialog-body')===dialogBody&&dialogBody.firstElementChild===openingAnchor;
    const openingOwner=Object.freeze({kind:'bulk-floors-read'});busy=openingOwner;
    try{
      const data=await api('/api/hotels/'+identity.hotelId+'/room-settings/floors');
      if(busy!==openingOwner||!opening())return;
      if(!data||!Array.isArray(data.items)||data.items.some(f=>!f||!Number.isSafeInteger(f.floorId)||!Number.isSafeInteger(f.levelNo)))throw Error('楼层数据不完整，请稍后重试。');
      const floors=data.items;
      if(!floors.length){dialog('批量建档','<p>本店还没有楼栋 / 楼层。先在客房设置里建立楼层，再来批量建档。</p>','关闭',close);return;}
      const 楼栋们=[...new Set(floors.map(f=>f.buildingName||'未设置'))].sort();
      const form={items:[],核对过:false};bulkForm=form;
      dialog('批量建档（先预览再保存）',
        '<p>按「楼层号 + 两位尾号」生成房号，例如 1 层 01 号 = <code>101</code>。楼层号与房号含 4 的自动跳过（本店规则），跳过的不写入。</p>'
        +'<div class="bulk-fields">'
        +'<label>楼栋<select id="rd-bulk-building">'+楼栋们.map(b=>'<option value="'+esc(b)+'">'+esc(b)+'</option>').join('')+'</select></label>'
        +'<label>起始楼层<input id="rd-bulk-floor-from" type="number" min="1" max="99" value="1"></label>'
        +'<label>结束楼层<input id="rd-bulk-floor-to" type="number" min="1" max="99" value="3"></label>'
        +'<label>每层起始尾号<input id="rd-bulk-room-from" type="number" min="1" max="99" value="1"></label>'
        +'<label>每层结束尾号<input id="rd-bulk-room-to" type="number" min="1" max="99" value="10"></label>'
        +'<label class="bulk-wide">额外跳过尾号<input id="rd-bulk-skip" placeholder="例如 03,13；留空则不跳"></label>'
        +'</div>'
        +'<button type="button" class="button secondary" id="rd-bulk-generate">生成并核对</button>'
        +'<div id="rd-bulk-result" role="status" style="margin-top:10px"></div>'
        +'<label><input type="checkbox" id="rd-bulk-confirm" disabled> 已核对预览清单，确认一次性建档</label>'
        +'<p id="rd-bulk-status" role="status" class="dialog-note"></p>',
        '保存建档',()=>saveBulkRooms(form));
      const status=$('rd-bulk-status'),result=$('rd-bulk-result'),consent=$('rd-bulk-confirm'),anchor=dialogBody.firstElementChild,button=$('dialog-confirm');
      const current=()=>auth===identity&&bulkForm===form&&$('rd-table')===page&&page?.isConnected&&$('dialog-body')===dialogBody&&dialogBody.firstElementChild===anchor&&$('rd-bulk-status')===status&&$('rd-bulk-result')===result&&$('rd-bulk-confirm')===consent&&$('dialog-confirm')===button;
      const fields=['rd-bulk-building','rd-bulk-floor-from','rd-bulk-floor-to','rd-bulk-room-from','rd-bulk-room-to','rd-bulk-skip'];
      const signature=()=>JSON.stringify(fields.map(id=>$(id)?.value));
      const 状态=()=>status;
      form.核对=()=>current()&&signature()===form.signature&&form.核对过&&form.items.length>0&&$('rd-bulk-confirm').checked&&!busy;
      $('rd-bulk-confirm').onchange=()=>{$('dialog-confirm').disabled=!form.核对();};
      $('rd-bulk-generate').onclick=async()=>{
        if(busy||!current())return;
        const version=(form.version||0)+1;form.version=version;const inputSignature=signature();
        const owner=Object.freeze({kind:'bulk-room-preview'});busy=owner;
        const active=()=>busy===owner&&current()&&version===form.version&&signature()===inputSignature;
        const 框=result;
        form.核对过=false;form.items=[];$('rd-bulk-confirm').checked=false;$('rd-bulk-confirm').disabled=true;$('dialog-confirm').disabled=true;
        状态().textContent='';
        try{
          const {项,缺层}=生成批量清单(floors,$('rd-bulk-building').value,
            Number($('rd-bulk-floor-from').value),Number($('rd-bulk-floor-to').value),
            Number($('rd-bulk-room-from').value),Number($('rd-bulk-room-to').value),$('rd-bulk-skip').value);
          if(项.length===0)throw Error('这个范围生成不出任何房号，请放宽范围。');
          if(项.length>200)throw Error('一次最多 200 间（本次 '+项.length+' 间）。请缩小范围后分批建档。');
          状态().textContent='正在让服务端逐项核对…';
          const 预=await api('/api/hotels/'+identity.hotelId+'/room-settings/rooms/bulk-preview',{items:项},'POST');
          if(!active())return;
          if(!预||!预.counts||!['create','exists','floorNotFound'].every(key=>Number.isSafeInteger(预.counts[key])&&预.counts[key]>=0)||预.counts.create+预.counts.exists+预.counts.floorNotFound!==项.length)throw Error('核对结果不完整，请重试。');
          if(!Array.isArray(预.items)||预.total!==项.length||预.items.length!==项.length)throw Error('preview_items_incomplete');
          const seen=new Set(),actualCounts={create:0,exists:0,floorNotFound:0};
          for(const row of 预.items){
            if(!row||typeof row.roomNo!=='string'||!Number.isSafeInteger(row.floorId)||row.floorId<=0||!['create','exists','floor_not_found'].includes(row.outcome))throw Error('invalid_preview_item');
            const key=JSON.stringify([row.floorId,row.roomNo]);
            if(seen.has(key)||!项.some(item=>item.roomNo===row.roomNo&&item.floorId===row.floorId))throw Error('preview_target_mismatch');
            seen.add(key);actualCounts[row.outcome==='floor_not_found'?'floorNotFound':row.outcome]++;
          }
          if(!['create','exists','floorNotFound'].every(key=>actualCounts[key]===预.counts[key]))throw Error('preview_counts_mismatch');
          form.items=项;form.核对过=true;form.signature=inputSignature;
          const 例=项.slice(0,12).map(x=>x.roomNo).join('、');
          框.innerHTML='<p><b>共 '+项.length+' 间</b>：可新建 <b>'+Number(预.counts.create)+'</b> 间，'
            +'已存在 '+Number(预.counts.exists)+' 间，楼层不存在 '+Number(预.counts.floorNotFound)+' 间。</p>'
            +(缺层.length?'<p role="alert" class="dialog-note" style="color:#b00020">这些楼层在本店还没建：'+esc(缺层.join('、'))+' —— 属于它们的房号不会写入。</p>':'')
            +'<p class="dialog-note">前几间：'+esc(例)+(项.length>12?' …':'')+'</p>'
            +(Number(预.counts.exists)||Number(预.counts.floorNotFound)
              ?'<p role="alert" class="dialog-note" style="color:#b00020">有已存在或楼层不存在的房号：整批<b>一间都不会建</b>。请改范围或先核对台账，不要重复提交。</p>'
              :'<p>核对通过，可以保存。</p>');
          /* 有冲突就不让勾选：否则用户以为「建了能建的那些」。服务端也会整批拒绝，这里只是提前说清。 */
          const 可保存=Number(预.counts.create)===项.length;
          $('rd-bulk-confirm').disabled=!可保存;
          状态().textContent=可保存?'':'有冲突项，已禁止提交。';
        }catch(e){
          if(active()){框.innerHTML='';状态().textContent='核对失败，未建立任何房间；请重新生成并核对。';}
        }finally{if(busy===owner){busy=false;if(current())button.disabled=!form.核对();}}
      };
      $('dialog-confirm').disabled=true;
    }catch(e){
      if(busy!==openingOwner||!opening())return;
      dialog('批量建档','<p role="alert">楼层读取失败，请稍后只读重试；没有建立任何房间。</p>','关闭',close);
    }finally{if(busy===openingOwner)busy=false;}
  }
  async function saveBulkRooms(form){
    if(!auth||busy||bulkForm!==form||!form.核对||!form.核对())return;
    if(!Array.isArray(form.items)||form.items.length===0||form.items.length>200)return;
    const identity=auth,items=Object.freeze(form.items.map(item=>Object.freeze({roomNo:item.roomNo,floorId:item.floorId}))),numbers=items.map(item=>item.roomNo),dialogBody=$('dialog-body'),confirm=$('dialog-confirm'),cancel=$('dialog-cancel'),closeButton=$('dialog-close'),status=$('connected-status');
    let anchor=dialogBody.firstElementChild,page=$('rd-table'),receipt=null;
    const current=()=>auth===identity&&bulkForm===form&&$('dialog-body')===dialogBody&&dialogBody.firstElementChild===anchor&&$('rd-table')===page&&page?.isConnected&&$('dialog-confirm')===confirm&&$('dialog-cancel')===cancel&&$('dialog-close')===closeButton&&$('connected-status')===status;
    const result=html=>{dialogBody.innerHTML=html;anchor=dialogBody.firstElementChild;};
    const readback=async(owner)=>{
      const data=await api('/api/hotels/'+identity.hotelId+'/frontdesk/rooms');
      if(busy!==owner||!current())return;
      if(!data||!validRoomRows(data.items))throw Error('invalid_bulk_ledger');
      const matches=items.every(item=>{const found=data.items.filter(row=>row.roomNo===item.roomNo);const expected=receipt?.created.find(row=>row.roomNo===item.roomNo);return found.length===1&&(!receipt||found[0].roomId===expected?.roomId);});
      if(matches){
        for(const item of items){
          const target=data.items.find(row=>row.roomNo===item.roomNo);
          if(!target||!Number.isSafeInteger(target.roomId)||target.roomId<=0)throw Error('invalid_bulk_detail_target');
          const detail=await api('/api/hotels/'+identity.hotelId+'/room-settings/rooms/'+target.roomId);
          if(busy!==owner||!current())return;
          if(!detail||detail.roomId!==target.roomId||detail.roomNo!==item.roomNo||detail.floorId!==item.floorId)throw Error('bulk_detail_fields_unverified');
        }
      }
      rows=data.items;showRoomDirectory(data.items);page=$('rd-table');
      const verified=!!receipt&&matches;
      const message=verified?'本批 '+items.length+' 间的请求、回执、原台账及逐间资料的房间ID/房号/楼层已一致；建档不代表可开门。':matches?'本批房号已在原台账读到；未取得可信创建回执，本次建档结果仍待核对，不要重复提交。':'本批目标未逐条一致，未确认批量建档成功；请只读核对，不要重复提交。';
      status.textContent=message;result('<p>'+esc(message)+'</p>');
      confirm.textContent=verified?'完成':'只读核对台账';confirm.onclick=verified?close:()=>run(false);
    };
    const run=async(write)=>{
      if(busy||!current())return;
      const owner=Object.freeze({kind:'bulk-room-save-readback'});busy=owner;confirm.disabled=true;cancel.disabled=true;closeButton.disabled=true;
      try{
        if(write){
          const response=await api('/api/hotels/'+identity.hotelId+'/room-settings/rooms/bulk',{items,confirmed:true},'POST');
          if(busy!==owner||!current())return;
          const check=批量回执判定(numbers,response);
          const created=response?.created;
          if(!check.ok||!Array.isArray(created)||created.some(row=>!row||!Number.isSafeInteger(row.roomId)||row.roomId<=0||row.floorId!==items.find(item=>item.roomNo===row.roomNo)?.floorId)||new Set(created.map(row=>row.roomId)).size!==items.length)throw Error('invalid_bulk_receipt');
          receipt={created:created.map(row=>({roomId:row.roomId,roomNo:row.roomNo,floorId:row.floorId}))};
        }
        await readback(owner);
      }catch(error){if(busy===owner&&current()){
        const denied=write&&error?.已拒绝===true;
        result('<p role="alert">'+(denied?'原接口明确拒绝本次批量建档；请先核对台账及预览。':'本次提交或读回结果尚未确认，服务端可能已提交；请只读核对台账，不要重复提交。')+'</p>');
        confirm.textContent='只读核对台账';confirm.onclick=()=>run(false);
      }}finally{if(busy===owner){if(current()){confirm.disabled=false;cancel.disabled=false;closeButton.disabled=false;cancel.hidden=false;}busy=false;}}
    };
    await run(true);
  }

  let newForm=null;
  function openNewRoomDialog(){
    if(!auth||busy)return;
    const identity=auth;
    const form={version:0,verified:'',floors:new Set()};newForm=form;
    dialog('新增客房（建档）','<p>仅登记客房，不绑定门锁，不预设清洁可售。</p><label>房号<input id="rd-new-roomno" placeholder="如 105"></label><button type="button" class="button secondary" id="rd-new-check">核对房号</button><label>楼栋 / 楼层<select id="rd-new-floor" disabled><option value="">先填写房号</option></select></label><label><input type="checkbox" id="rd-new-confirm">已核对房号和楼层，确认建档</label><p id="rd-new-status" role="status"></p><button type="button" class="button secondary" id="rd-new-ai">AI</button><div id="rd-new-help" hidden></div>','保存建档',()=>saveNewRoom(form));
    const roomno=$('rd-new-roomno'),floor=$('rd-new-floor'),consent=$('rd-new-confirm'),status=$('rd-new-status');
    const current=()=>auth===identity&&newForm===form&&$('rd-new-roomno')===roomno&&$('preview-dialog').open;
    const valid=()=>current()&&auth&&!busy&&consent.checked&&form.verified===roomno.value.trim()&&form.floors.has(Number(floor.value))&&!floor.disabled;
    const update=()=>{if(current())$('dialog-confirm').disabled=!valid();};
    roomno.oninput=()=>{form.version++;form.verified='';form.floors.clear();floor.innerHTML='<option value="">先核对房号</option>';floor.disabled=true;consent.checked=false;status.textContent='';update();};
    roomno.onchange=async()=>{
      if(!current())return;
      const rn=roomno.value.trim(),version=++form.version;form.verified='';consent.checked=false;floor.disabled=true;update();
      if(!/^[1-9][0-9]{0,7}$/.test(rn)||rn.includes('4')){status.textContent='房号不能含4、前导0或非数字。';return;}
      status.textContent='正在读取可选楼层…';
      try{
        const data=await api('/api/hotels/'+identity.hotelId+'/room-settings/floors?roomNo='+encodeURIComponent(rn));
        if(!current()||version!==form.version||rn!==roomno.value.trim())return;
        if(!data||!Array.isArray(data.items)||data.items.some(f=>!f||!Number.isSafeInteger(f.floorId)||f.floorId<=0))throw Error('楼层数据不完整，请重新核对。');
        form.floors=new Set(data.items.map(f=>f.floorId));form.verified=rn;
        floor.innerHTML='<option value="">请选择楼栋 / 楼层</option>'+data.items.map(f=>'<option value="'+f.floorId+'">'+esc(f.buildingName||'未设置')+' / '+esc(f.floorName||'未设置')+'</option>').join('');floor.disabled=!data.items.length;status.textContent=data.items.length?'请选择楼层并核对确认。':'没有可选楼层。';
      }catch(e){if(current()&&version===form.version){floor.disabled=true;status.textContent='可选楼层读取失败，请重新核对房号；未保存客房。';}}
      update();
    };
    $('rd-new-check').onclick=roomno.onchange;
    floor.onchange=()=>{consent.checked=false;update();};consent.onchange=update;
    挂内联指导('rd-new-ai','rd-new-help','room-settings');
    form.valid=valid;update();
  }
  async function saveNewRoom(form){
    if(!auth||busy||newForm!==form||!form.valid())return;
    const identity=auth,rn=$('rd-new-roomno').value.trim(),floorId=Number($('rd-new-floor').value),dialogBody=$('dialog-body'),confirm=$('dialog-confirm'),cancel=$('dialog-cancel'),closeButton=$('dialog-close');
    let anchor=dialogBody.firstElementChild,page=$('rd-table'),saved=null;
    const current=()=>auth===identity&&newForm===form&&$('dialog-body')===dialogBody&&dialogBody.firstElementChild===anchor&&$('rd-table')===page&&page?.isConnected&&$('dialog-confirm')===confirm&&$('dialog-cancel')===cancel&&$('dialog-close')===closeButton;
    const result=html=>{dialogBody.innerHTML=html;anchor=dialogBody.firstElementChild;};
    const readback=async(owner)=>{
      const data=await api('/api/hotels/'+identity.hotelId+'/frontdesk/rooms');
      if(busy!==owner||!current())return false;
      if(!data||!validRoomRows(data.items))throw Error('invalid_ledger');
      const matches=data.items.filter(r=>r.roomNo===rn&&(!saved||r.roomId===saved.roomId));
      if(matches.length!==1)throw Error('room_target_unverified');
      const match=matches[0],detail=await api('/api/hotels/'+identity.hotelId+'/room-settings/rooms/'+match.roomId);
      if(busy!==owner||!current())return false;
      if(!detail||detail.roomId!==match.roomId||detail.roomNo!==rn||detail.floorId!==floorId)throw Error('room_fields_unverified');
      rows=data.items;staleMsg='';showRoomDirectory(data.items);page=$('rd-table');
      result('<p>'+esc(saved?'已建档并从原台账与客房资料读回确认：':'原台账存在此房号且资料一致；本次建档结果仍需核对：')+esc(rn)+'，状态：'+esc(names[match.state])+'</p><p>建档不代表可开门。</p>');
      confirm.textContent='完成';confirm.onclick=close;return true;
    };
    const run=async(write)=>{
      if(busy||!current())return;
      const owner=Object.freeze({kind:'new-room-save-readback'});busy=owner;confirm.disabled=true;cancel.disabled=true;closeButton.disabled=true;
      try{
        if(write){
          const response=await api('/api/hotels/'+identity.hotelId+'/room-settings/rooms',{floorId,roomNo:rn,confirmed:true});
          if(busy!==owner||!current())return;
          if(!response||!Number.isSafeInteger(response.roomId)||response.roomId<=0||response.roomNo!==rn||response.floorId!==floorId)throw Error('room_receipt_unverified');
          saved={roomId:response.roomId};
        }
        await readback(owner);
      }catch(e){if(busy===owner&&current()){
        result('<p>尚未确认客房建档与资料一致，请只读核对台账，不要重复提交建档。</p>');
        confirm.textContent='只读核对台账';confirm.onclick=()=>run(false);
      }}finally{if(busy===owner){if(current()){confirm.disabled=false;cancel.disabled=false;closeButton.disabled=false;cancel.hidden=true;}busy=false;}}
    };
    await run(true);
  }

  function captureRoomPage(){
    const identity=auth,page=$('rd-table'),dialogChild=$('dialog-body').firstElementChild;
    return ()=>auth===identity&&page&&$('rd-table')===page&&page.isConnected&&$('dialog-body').firstElementChild===dialogChild;
  }
  function validateRoomDetail(d,roomId){
    if(!d||d.roomId!==roomId||typeof d.roomNo!=='string'||!d.roomNo.trim()||!Number.isSafeInteger(d.floorId)||d.floorId<=0||typeof d.editable!=='boolean'||[d.buildingName,d.floorName].some(x=>x!==null&&typeof x!=='string'))throw Error('客房资料响应不完整，请只读刷新核对。');
    return d;
  }
  async function openRoomDetails(roomId,items){
    if(!auth||busy||!Number.isSafeInteger(roomId)||roomId<=0)return;
    const identity=auth,pageNode=$('rd-table'),pageCurrent=captureRoomPage(),status=$('rd-stale')||$('connected-status'),owner=Object.freeze({kind:'room-detail-read'});busy=owner;
    const current=()=>busy===owner&&pageCurrent()&&($('rd-stale')||$('connected-status'))===status;
    if(status)status.textContent='正在只读读取客房资料，请稍候（最长约15秒）…';
    try{
      // Reuse the existing per-room view_frontdesk contract. Never borrow a write-settings approval just to display fields.
      const data=await api('/api/hotels/'+identity.hotelId+'/frontdesk/rooms');
      if(!current())return;
      if(!data||!validRoomRows(data.items))throw Error('invalid-room-readback');
      const matches=data.items.filter(row=>row.roomId===roomId),row=matches[0];
      if(matches.length!==1||[row.buildingName,row.floorName,row.roomType].some(value=>value!=null&&typeof value!=='string'))throw Error('room-readback-not-authorized');
      if(status)status.textContent='已只读读取 '+row.roomNo+' 客房资料；尚未修改房间。';
      const dialogBody=$('dialog-body');let detailAnchor=null;
      dialog(row.roomNo+' · 客房资料（只读）',
        '<dl><dt>本地房间编号</dt><dd>'+roomId+'</dd><dt>房号</dt><dd>'+esc(row.roomNo)+'</dd><dt>楼栋</dt><dd>'+esc(row.buildingName||'未设置')+'</dd><dt>楼层</dt><dd>'+esc(row.floorName||'未设置')+'</dd><dt>房型</dt><dd>'+esc(row.roomType||'未设置')+'</dd><dt>房态</dt><dd>'+esc(names[row.state]||'待核对')+'</dd></dl><p>来源：本次原房态只读接口，已按当前员工逐房查看权限过滤。不显示住客或卡号，不证明设备连接。</p><p>修改房号 / 楼层请返回台账点“编辑”，仍须核对原设置权限与审批；本详情不代替编辑授权。</p><button type="button" id="rd-local-device-read">只读核对本房本地设备关联</button><div id="rd-local-device-result" role="status">尚未查询；设备类别和厂家身份未核实。</div>',
        '关闭',()=>{if(busy||auth!==identity||$('rd-table')!==pageNode||!pageNode?.isConnected||!$('preview-dialog').open||$('dialog-body')!==dialogBody||dialogBody.firstElementChild!==detailAnchor)return;close();});
      detailAnchor=dialogBody.firstElementChild;
      const localButton=$('rd-local-device-read'),localResult=$('rd-local-device-result');
      const ownsLocal=()=>auth===identity&&$('rd-table')===pageNode&&pageNode?.isConnected&&$('preview-dialog').open&&$('dialog-body')===dialogBody&&dialogBody.firstElementChild===detailAnchor&&$('rd-local-device-read')===localButton&&$('rd-local-device-result')===localResult;
      localButton.onclick=async()=>{
       if(busy||!ownsLocal())return;const readOwner=Object.freeze({kind:'room-local-device-read'});busy=readOwner;localButton.disabled=true;localResult.textContent='正在只读核对本地关联…';
       try{const d=await api('/api/hotels/'+identity.hotelId+'/rooms/'+roomId+'/local-devices');
        if(busy!==readOwner||!ownsLocal())return;
        if(!d||d.localRoomId!==roomId||d.roomNo!==row.roomNo||d.coverage!=='authorized-local-room-associations-only'||d.vendorIdentityVerified!==false||d.executionEnabled!==false||!Array.isArray(d.items))throw Error('invalid');
        const ids=new Set();for(const x of d.items){if(!x||!Number.isSafeInteger(x.localDeviceId)||x.localDeviceId<1||ids.has(x.localDeviceId)||x.localRoomId!==roomId||x.deviceCategory!=='unknown'||x.physicalConnectionVerified!==false||typeof x.deviceNo!=='string'||x.deviceNo.length>256||x.firmwareVersion!==null&&(typeof x.firmwareVersion!=='string'||x.firmwareVersion.length>256))throw Error('invalid');ids.add(x.localDeviceId);}
        localResult.innerHTML=d.items.length?'<table><thead><tr><th>本地设备编号</th><th>台账设备号</th><th>固件台账</th><th>类别</th></tr></thead><tbody>'+d.items.map(x=>'<tr><td>'+x.localDeviceId+'</td><td>'+esc(x.deviceNo)+'</td><td>'+esc(x.firmwareVersion||'未提供')+'</td><td>未知</td></tr>').join('')+'</tbody></table><p>仅为本次本地台账关联，设备编号不等于发卡器ID或厂家房间ID；不证明当前在线、厂家绑定或写卡授权。</p>':'<p>本次未返回本房本地设备关联，不能据此判定厂家无设备或离线。</p>';
       }catch{if(busy===readOwner&&ownsLocal())localResult.textContent='未取得当前获准的本地关联，旧结果已清除。请核对本房read_device权限后只读重试；未操作厂家或设备。';}
       finally{if(busy===readOwner){busy=false;if(ownsLocal())localButton.disabled=false;}}
      };
    }catch(error){if(current()&&status)status.textContent='客房资料未读取：未取得当前获准房间资料，请核对原查看权限并只读刷新重试；未修改房间。';}
    finally{if(busy===owner)busy=false;}
  }
  function validateRoomTypeOptions(d,roomId){
    if(!d||d.roomId!==roomId||typeof d.roomNo!=='string'||!d.roomNo.trim()||!Number.isSafeInteger(d.revision)||d.revision<0||typeof d.assignable!=='boolean'||!Array.isArray(d.items)||d.items.some(item=>!item||!Number.isSafeInteger(item.roomTypeId)||item.roomTypeId<=0||typeof item.name!=='string'||!item.name.trim())||new Set(d.items.map(item=>item.roomTypeId)).size!==d.items.length)throw Error('invalid-room-type-options');
    if(d.roomTypeId!==null&&(!Number.isSafeInteger(d.roomTypeId)||!d.items.some(item=>item.roomTypeId===d.roomTypeId&&item.name===d.roomTypeName)))throw Error('invalid-current-room-type');
    if(d.roomTypeId===null&&d.roomTypeName!==null)throw Error('invalid-current-room-type');
    return d;
  }
  async function openRoomTypeDialog(roomId){
    if(!auth||busy)return;
    const identity=auth,pageCurrent=captureRoomPage(),openingOwner=Object.freeze({kind:'room-type-options-read'});busy=openingOwner;
    let page=$('rd-table');
    try{
      const endpoint='/api/hotels/'+identity.hotelId+'/room-settings/rooms/'+roomId+'/room-type';
      const d=validateRoomTypeOptions(await api(endpoint),roomId);
      if(busy!==openingOwner||!pageCurrent())return;
      const initial=await api('/api/hotels/'+identity.hotelId+'/frontdesk/rooms');
      if(busy!==openingOwner||!pageCurrent())return;
      if(!initial||!validRoomRows(initial.items))throw Error('invalid-room-type-initial-ledger');
      const original=initial.items.filter(row=>row.roomId===roomId);
      if(original.length!==1||original[0].roomNo!==d.roomNo||original[0].revision!==d.revision||(original[0].roomType??null)!==d.roomTypeName)throw Error('room-type-initial-ledger-changed');
      // Missing or malformed capability never enables writes, including older servers.
      d.writerAvailable=d.writerAvailable===true;d.assignable=d.assignable&&d.writerAvailable;
      if(!d.writerAvailable)d.blockReason='房型可信写入能力尚未接入；当前仅可查看已有房型和当前分配，不能保存。';
      const snapshot={...original[0]},catalog=new Map(d.items.map(item=>[item.roomTypeId,item.name]));
      busy=false;
      const catalogHtml='<section aria-label="本酒店已有房型目录"><h3>本酒店已有房型</h3>'+(!d.items.length?'<p>本酒店没有可读取的已有房型。</p>':'<table class="staff-table"><thead><tr><th>房型名称</th><th>当前房间</th></tr></thead><tbody>'+d.items.map(item=>'<tr><td>'+esc(item.name)+'</td><td>'+esc(item.roomTypeId===d.roomTypeId?'当前分配':'—')+'</td></tr>').join('')+'</tbody></table>')+'</section>';
      dialog(d.roomNo+' · 分配已有房型','<p>只分配本酒店已有房型，不新增/删除房型，不改变清洁、入住、卡或设备关系。房号和楼层修改需另行保存。</p><p>当前房型：'+esc(d.roomTypeName||'未设置')+'</p>'+catalogHtml+'<label>已有房型<select id="rd-type-select"'+(!d.assignable||!d.items.length?' disabled':'')+'><option value="">请选择已有房型</option>'+d.items.map(item=>'<option value="'+item.roomTypeId+'"'+(d.roomTypeId===item.roomTypeId?' selected':'')+'>'+esc(item.name)+'</option>').join('')+'</select></label><label><input type="checkbox" id="rd-type-consent">已核对房间与房型，确认分配</label><p id="rd-type-status" role="status">'+esc(!d.writerAvailable?d.blockReason:!d.items.length?'本酒店没有可选的已有房型。本轮不创建房型，不能假保存。':!d.assignable?d.blockReason||'当前房间不允许分配。':'选择不同的已有房型并核对确认。')+'</p>','保存房型',()=>run(true));
      const body=$('dialog-body'),confirm=$('dialog-confirm'),cancel=$('dialog-cancel'),closeButton=$('dialog-close'),select=$('rd-type-select'),consent=$('rd-type-consent');
      let anchor=body.firstElementChild,selection=null,receiptVerified=false;
      const current=()=>auth===identity&&$('rd-table')===page&&page?.isConnected&&$('preview-dialog').open&&$('dialog-body')===body&&body.firstElementChild===anchor&&$('dialog-confirm')===confirm&&$('dialog-cancel')===cancel&&$('dialog-close')===closeButton;
      const update=()=>{if(current())confirm.disabled=busy||!d.assignable||!consent.checked||!catalog.has(Number(select.value))||Number(select.value)===d.roomTypeId;};
      const result=html=>{body.innerHTML=html;anchor=body.firstElementChild;};
      async function run(write){
        if(!current()||busy)return;
        if(write){if(!d.assignable||!consent.checked||!catalog.has(Number(select.value))||Number(select.value)===d.roomTypeId)return;selection={id:Number(select.value),name:catalog.get(Number(select.value))};}
        if(!selection)return;
        const owner=Object.freeze({kind:'room-type-save-readback'});busy=owner;confirm.disabled=true;cancel.disabled=true;closeButton.disabled=true;select.disabled=true;consent.disabled=true;
        try{
          if(write){
            const receipt=await api(endpoint,{roomTypeId:selection.id,revision:d.revision,confirmed:true},'PUT');
            if(busy!==owner||!current())return;
            if(!receipt||receipt.roomId!==roomId||receipt.roomTypeId!==selection.id||receipt.revision!==d.revision+1||receipt.roomTypeName!==selection.name)throw Error('room-type-receipt-unconfirmed');
            receiptVerified=true;
          }
          const metadata=validateRoomTypeOptions(await api(endpoint),roomId);
          if(busy!==owner||!current())return;
          if(metadata.roomNo!==d.roomNo||metadata.roomTypeId!==selection.id||metadata.roomTypeName!==selection.name||metadata.revision!==d.revision+1)throw Error('room-type-detail-unconfirmed');
          const ledger=await api('/api/hotels/'+identity.hotelId+'/frontdesk/rooms');
          if(busy!==owner||!current())return;
          if(!ledger||!validRoomRows(ledger.items))throw Error('invalid-room-type-ledger');
          const matches=ledger.items.filter(row=>row.roomId===roomId),back=matches[0];
          if(matches.length!==1||back.roomNo!==snapshot.roomNo||back.revision!==d.revision+1||back.roomType!==selection.name||back.state!==snapshot.state||back.guestLabel!==snapshot.guestLabel||back.arrival!==snapshot.arrival||back.departure!==snapshot.departure)throw Error('room-type-ledger-unconfirmed');
          rows=ledger.items;showRoomDirectory(ledger.items);page=$('rd-table');
          result('<p>'+esc(receiptVerified?'房型分配已保存并从资料与台账读回确认：':'只读已观察到目标房型；本次保存回执仍未确认：')+esc(selection.name)+'。</p><p>清洁房态与入住记录读回未变化；本次不操作实体设备。</p>');
          confirm.textContent='完成';confirm.onclick=close;cancel.hidden=true;
        }catch(error){if(busy===owner&&current()){
          result('<p>房型分配结果尚未确认，不会自动重复提交。请只读核对房型与台账；原业务状态不据此推定。</p>');
          confirm.textContent='只读核对房型';confirm.onclick=()=>run(false);cancel.hidden=true;
        }}finally{if(busy===owner){if(current()){confirm.disabled=false;cancel.disabled=false;closeButton.disabled=false;}busy=false;}}
      }
      select.onchange=()=>{consent.checked=false;update();};consent.onchange=update;update();
    }catch(error){if(busy===openingOwner&&pageCurrent())$('connected-status').textContent='已有房型读取不可用或台账已变化，请核对版本与设置权限后只读重试；未保存房型。';}
    finally{if(busy===openingOwner)busy=false;}
  }

  let editForm=null;
  async function openEditRoomDialog(roomId){
    if(!auth||busy)return;
    const identity=auth,pageNode=$('rd-table'),pageCurrent=captureRoomPage(),openingOwner=Object.freeze({kind:'edit-room-initial-read'});busy=openingOwner;
    try{
      const d=validateRoomDetail(await api('/api/hotels/'+identity.hotelId+'/room-settings/rooms/'+roomId),roomId);
      if(busy!==openingOwner||!pageCurrent())return;
      const form={originalRoomNo:String(d.roomNo),originalFloorId:Number(d.floorId),floors:new Set()};
      editForm=form;
      dialog('编辑客房（房号 / 楼层）',
        '<p>仅修改房号与所属楼层；不改变房态、入住、卡或门锁。</p>'+
        (d.editable?'':'<p role="alert" class="dialog-note" style="color:#b00020">'+esc(d.blockReason||'该房间当前不可编辑。')+'</p>')+
        '<label>房号<input id="rd-edit-roomno" value="'+esc(String(d.roomNo))+'"'+(d.editable?'':' disabled')+'></label>'+
        '<label>楼栋 / 楼层<select id="rd-edit-floor"'+(d.editable?'':' disabled')+'><option value="'+esc(String(d.floorId))+'">'+esc(d.buildingName||'未设置')+' / '+esc(d.floorName||'未设置')+'（当前）</option></select></label>'+
        '<label><input type="checkbox" id="rd-edit-confirm"'+(d.editable?'':' disabled')+'> 已核对房号和楼层，确认修改</label>'+
        '<p id="rd-edit-status" role="status"></p>'+
        '<p><button type="button" class="button secondary" id="rd-edit-type">分配已有房型（另行保存）</button></p>'+ 
        '<button type="button" class="button secondary" id="rd-edit-ai">AI</button>'+
        '<div id="rd-edit-help" hidden></div>',
        '保存修改',()=>saveEditRoom(form,roomId));
      const roomno=$('rd-edit-roomno'),floor=$('rd-edit-floor'),consent=$('rd-edit-confirm'),status=$('rd-edit-status');
      const current=()=>$('rd-table')===pageNode&&pageNode.isConnected&&auth===identity&&editForm===form&&$('rd-edit-roomno')===roomno&&$('preview-dialog').open;
      $('rd-edit-type').onclick=()=>{if(!current()||busy)return;close();void openRoomTypeDialog(roomId);};
      const valid=()=>current()&&auth&&!busy&&d.editable&&consent.checked&&form.floors.has(Number(floor.value))&&/^[1-9][0-9]{0,7}$/.test(roomno.value.trim())&&!roomno.value.trim().includes('4');
      const update=()=>{if(current())$('dialog-confirm').disabled=!valid();};
      if(d.editable){
        /* 改房号后必须重新读取可选楼层：否则 form.floors 被清空且不再填充，保存按钮会永久禁用，房号实际改不了。 */
        let floorSeq=0,floorTimer=null;
        const loadFloors=async()=>{
          if(!current()||(busy&&busy!==openingOwner))return;
          const rn=roomno.value.trim(),seq=++floorSeq;
          const floorCurrent=()=>current()&&seq===floorSeq&&rn===roomno.value.trim()&&(!busy||busy===openingOwner);
          if(!/^[1-9][0-9]{0,7}$/.test(rn)||rn.includes('4')){form.floors=new Set();status.textContent='房号不能含4、前导0或非数字。';update();return;}
          status.textContent='正在读取可选楼层…';
          try{
            const data=await api('/api/hotels/'+auth.hotelId+'/room-settings/floors?roomNo='+encodeURIComponent(rn));
            if(!floorCurrent())return;
            if(!data||!Array.isArray(data.items)||data.items.some(f=>!f||!Number.isSafeInteger(f.floorId)||f.floorId<=0))throw Error('楼层数据不完整，请重新核对。');
            const same=rn===String(d.roomNo);
            form.floors=new Set(data.items.map(f=>Number(f.floorId)));
            const opts=data.items.map(f=>'<option value="'+esc(String(f.floorId))+'">'+esc(f.buildingName||'未设置')+' / '+esc(f.floorName||'未设置')+((same&&Number(f.floorId)===Number(d.floorId))?'（当前）':'')+'</option>');
            if(same&&!form.floors.has(Number(d.floorId))){
              form.floors.add(Number(d.floorId));
              opts.unshift('<option value="'+esc(String(d.floorId))+'">'+esc(d.buildingName||'未设置')+' / '+esc(d.floorName||'未设置')+'（当前）</option>');
            }
            floor.innerHTML=(same?'':'<option value="">请选择楼栋 / 楼层</option>')+(opts.join('')||'<option value="">没有可选楼层</option>');
            floor.value=same?String(d.floorId):'';
            status.textContent=data.items.length?'请选择楼层并核对确认。':'没有可选楼层。';
          }catch(e){if(floorCurrent()){form.floors=new Set();status.textContent='可选楼层读取失败，请重新核对房号；未修改客房。';}}
          if(floorCurrent())update();
        };
        roomno.oninput=()=>{form.floors=new Set();consent.checked=false;status.textContent='';update();clearTimeout(floorTimer);floorTimer=setTimeout(()=>{void loadFloors();},300);};
        floor.onchange=()=>{consent.checked=false;update();};
        consent.onchange=update;
        挂内联指导('rd-edit-ai','rd-edit-help','room-settings',null);
        void loadFloors();
      }else{$('dialog-confirm').disabled=true;}
      update();
    }catch(e){if(busy===openingOwner&&pageCurrent())$('connected-status').textContent='客房资料读取失败，请只读核对后重试；未修改客房。';}
    finally{if(busy===openingOwner)busy=false;}
  }
  async function saveEditRoom(form,roomId){
    if(!form||!auth||busy)return;
    const identity=auth,roomInput=$('rd-edit-roomno'),floorInput=$('rd-edit-floor'),body=$('dialog-body'),confirm=$('dialog-confirm'),cancel=$('dialog-cancel'),closeButton=$('dialog-close');
    let ownedPage=$('rd-table'),anchor=body.firstElementChild,receiptVerified=false;
    if(editForm!==form||!roomInput||!floorInput)return;
    const active=()=>$('rd-table')===ownedPage&&ownedPage?.isConnected&&auth===identity&&editForm===form&&$('preview-dialog').open&&$('dialog-body')===body&&body.firstElementChild===anchor&&$('dialog-confirm')===confirm&&$('dialog-cancel')===cancel&&$('dialog-close')===closeButton;
    const rn=roomInput.value.trim(),floorId=Number(floorInput.value),originalRoomNo=form.originalRoomNo,originalFloorId=form.originalFloorId;
    const result=html=>{body.innerHTML=html;anchor=body.firstElementChild;form.resultNode=anchor;};
    const run=async(write)=>{
      if(busy||!active())return;
      const owner=Object.freeze({kind:'edit-room-save-readback'});busy=owner;confirm.disabled=true;cancel.disabled=true;closeButton.disabled=true;
      try{
        if(write){
          const response=await api('/api/hotels/'+identity.hotelId+'/room-settings/rooms/'+roomId,{roomNo:rn,floorId,originalRoomNo,originalFloorId,confirmed:true},'PUT');
          if(busy!==owner||!active())return;
          if(!response||response.roomId!==roomId||response.roomNo!==rn||response.floorId!==floorId)throw Error('edit_receipt_unverified');
          receiptVerified=true;
        }
        const rawDetail=await api('/api/hotels/'+identity.hotelId+'/room-settings/rooms/'+roomId);
        if(busy!==owner||!active())return;
        const detail=validateRoomDetail(rawDetail,roomId);
        if(detail.roomNo!==rn||detail.floorId!==floorId)throw Error('edit_detail_unverified');
        const data=await api('/api/hotels/'+identity.hotelId+'/frontdesk/rooms');
        if(busy!==owner||!active())return;
        if(!data||!validRoomRows(data.items))throw Error('invalid_edit_ledger');
        const matches=data.items.filter(row=>row.roomId===roomId);
        if(matches.length!==1||matches[0].roomNo!==rn)throw Error('edit_ledger_unverified');
        rows=data.items;showRoomDirectory(data.items);ownedPage=$('rd-table');
        result('<p>'+esc(receiptVerified?'已从原客房资料与台账读回确认：':'原客房资料与台账已读到目标字段；本次修改回执仍未确认：')+esc(rn)+'，楼层一致。</p><p>不核实门锁、卡务或实体结果。</p>');
        confirm.textContent='完成';confirm.onclick=close;
      }catch(e){if(busy===owner&&active()){
        result('<p>尚未确认客房修改结果；请只读核对，不要重复提交修改。</p>');
        confirm.textContent='只读核对资料与台账';confirm.onclick=()=>run(false);
      }}finally{if(busy===owner){if(active()){confirm.disabled=false;cancel.disabled=false;closeButton.disabled=false;cancel.hidden=true;}busy=false;}}
    };
    await run(true);
  }

  const navBtn=document.querySelector('[data-connected-page="room-settings"]');
  if(navBtn)navBtn.addEventListener('click',e=>{
    if(!auth)return;
    e.stopImmediatePropagation();
    void loadRoomDirectory();
  },true);
})();






