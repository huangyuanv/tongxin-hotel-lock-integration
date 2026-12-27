export type CardClearPlan={port:string;hotelInfo:string;expectedCardId:string;confirmClear:true;
 /** 预览时读到的卡内内容指纹；确认时在同一排队槽位里重读比对，不一致就零清。 */
 expectCardState?:string;
 expectedCurrentRoom:{buildNo:number;floorNo:number;mac:string;expiresAtSeconds:number;allowLockOut:false}};
export function validateCardClear(p:CardClearPlan):void{
 const r=p.expectedCurrentRoom;
 if(p.confirmClear!==true||!/^COM[1-9][0-9]{0,2}$/.test(p.port)||Number(p.port.slice(3))>256||!p.hotelInfo.trim()
 ||!/^[a-zA-Z0-9]{1,64}$/.test(p.expectedCardId)||!r||!Number.isInteger(r.buildNo)||r.buildNo<1||r.buildNo>254
 ||!Number.isInteger(r.floorNo)||r.floorNo<1||r.floorNo>255||!/^[a-fA-F0-9]{12}$/.test(r.mac)||/^(000000000000|ffffffffffff)$/i.test(r.mac)
 ||!Number.isSafeInteger(r.expiresAtSeconds)||r.expiresAtSeconds<=0||r.expiresAtSeconds>0xffffffff||r.allowLockOut!==false)
 throw new Error('Invalid card return plan');
}
