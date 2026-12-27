import assert from 'node:assert/strict'
import { test } from 'node:test'

// R127. Only the page's preview handler and its original state checks are used.
const auth = { hotelId: 7, token: 'fixture' }
globalThis.当前卡务厂商 = 'tongxin'
const node = { isConnected: true }
const document = { getElementById: () => node }
const 卡路径 = () => '/room-card'
const 锁对话 = () => {}
const 解锁对话 = () => {}
const 绘制发卡 = () => {}
let busy = null, 发卡, api
function 卡时刻(iso){const t=Date.parse(iso);if(!Number.isFinite(t))return null;return new Date(t).toISOString().replace(/\.\d+Z$/,'Z');}
function 同欣单房当前(本轮,身份,体){return 发卡===本轮&&auth===身份&&发卡有效()&&document.getElementById('db-issue-card-body')===体&&体?.isConnected!==false;}
function 发卡有效(){return !!(发卡&&auth&&发卡.hotelId===auth.hotelId&&发卡.会话===auth.token);}
async function 同欣单房准备(){
 if(busy||!发卡有效()||发卡.同欣已提交||globalThis.当前卡务厂商!=='tongxin')return;
 const 本轮=发卡,身份=auth,体=document.getElementById('db-issue-card-body');if(!体||本轮.已读||本轮.房锁证据||本轮.证据已提交)return;
 const owner={operation:'同欣单房准备'};busy=owner;锁对话();本轮.提示='正在核对本房准备条件，未读取卡片。';绘制发卡();
 try{
  const 回=await api(卡路径()+'/evidence-preview',{roomId:本轮.roomId});if(!同欣单房当前(本轮,身份,体))return;
  if(回?.roomId!==本轮.roomId||typeof 回.roomNo!=='string'||!回.roomNo||!Number.isSafeInteger(回.localDeviceId)||回.localDeviceId<1||!Number.isSafeInteger(回.localIssuerId)||回.localIssuerId<1||typeof 回.operationId!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(回.operationId)||回.policyKind!=='new-guest-offline-issue'||回.expiresAt!==本轮.目标||回.executionEnabled!==false||回.requiresConfirmation!=='CONFIRM_ROOM_LOCK_AND_SINGLE_GUEST_POLICY'||!Number.isFinite(Date.parse(回.confirmationDeadline))||Date.parse(回.confirmationDeadline)<=Date.now())throw Error('未取得可核对房锁证据；可信房锁、既有绑定、租户或会话来源未就绪。');
  本轮.房锁证据={...回};本轮.证据已提交=false;本轮.提示='请核实上述房锁与单房策略，再明确确认；尚未读写卡。';
 }catch(e){if(同欣单房当前(本轮,身份,体)){本轮.已读=null;本轮.提示='准备未通过：'+String(e?.message||'未取得可信服务端回执')+' 当前缺少有效准备回执，读写入口关闭。';}}
 finally{if(busy===owner)busy=false;if(同欣单房当前(本轮,身份,体)){解锁对话();绘制发卡();}}
}
for (const entry of ['checkin','room']) {
  for (const [suffix,expected] of [['Z',true],['.000Z',false],['.123Z',false]]) {
    test(entry + ' ' + suffix, async () => {
      const expiresAt = '2030-01-01T00:00:00' + suffix
      const 新 = {roomId:88,roomNo:'888',departure:expiresAt}
      const r = 新
      let requests = 0
      api = async (path, input) => {
        assert.equal(path, '/room-card/evidence-preview')
        assert.equal(input.roomId, 88)
        requests++
        return {roomId:88,roomNo:'888',localDeviceId:1,localIssuerId:2,
          operationId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          policyKind:'new-guest-offline-issue',expiresAt,executionEnabled:false,
          requiresConfirmation:'CONFIRM_ROOM_LOCK_AND_SINGLE_GUEST_POLICY',
          confirmationDeadline:'2099-01-01T00:00:00Z'}
      }
      if (entry === 'checkin') {
    发卡={hotelId:auth.hotelId,会话:auth.token,roomId:新.roomId,roomNo:新.roomNo,目标:卡时刻(新.departure),已读:null,待核对:null,结果:new Map(),提示:'',场景:'checkin'};
      } else {
 发卡={hotelId:auth.hotelId,会话:auth.token,roomId:r.roomId,roomNo:r.roomNo,目标:卡时刻(r.departure),已读:null,待核对:null,结果:new Map(),提示:'',场景:'room'};
      }
      await 同欣单房准备()
      assert.equal(requests,1)
      assert.equal(Boolean(发卡.房锁证据),expected)
      assert.equal(busy,false)
      if (expected) assert.equal(发卡.房锁证据.executionEnabled,false)
    })
  }
}


