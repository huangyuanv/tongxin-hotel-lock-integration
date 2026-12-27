import {TTHotelNativeError} from './nativeReader.ts';
export const PUBLIC_CARD_ERRORS=new Set(['encoder_busy','encoder_connect_failed','card_unreadable','card_permission_read_failed','card_changed','card_runtime_unavailable','encoder_disconnect_failed','card_result_uncertain','card_service_unavailable']);
/** 只返回固定错误码，不输出原始异常、DLL参数、凭据或路径。 */
export function cardPublicError(error:unknown):string{
 if(!(error instanceof TTHotelNativeError))return 'card_service_unavailable';
 if(error.cardMayBeModified)return 'card_result_uncertain';
 switch(error.kind){
  case 'busy':return 'encoder_busy';
  case 'connect':return 'encoder_connect_failed';
  case 'card':return 'card_unreadable';
  case 'read':return 'card_permission_read_failed';
  case 'card_changed':return 'card_changed';
  /* 2026-11-11 第二轮：清卡前复核读不到身份（空指针/畸形响应/厂商非 0）。
     与 card_changed 分开报：「读到了但不是这张」≠「根本没读到」。两者都零写。
     ★ 公开码复用 card_unreadable（页面已译作「没能读到卡号，请把卡放稳后重试」）——
       不复用既有 card_identity_unreadable：那是「读到了卡但卡号/摘要不完整」的语义，
       同一个码背两种含义会让页面文案必然有一边是错的。 */
  case 'identity_unreadable':return 'card_unreadable';
  case 'architecture':case 'configuration':case 'exports':case 'load':return 'card_runtime_unavailable';
  case 'disconnect':return 'encoder_disconnect_failed';
  default:return 'card_service_unavailable';
 }
}
