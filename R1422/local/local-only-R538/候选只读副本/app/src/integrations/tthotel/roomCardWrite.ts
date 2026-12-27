/** 本机测试工具的房间卡计划；不是绕过租户、员工权限及审批的网页写卡入口。 */
export type RoomCardWrite = {
  expectedCurrentRoom?:{buildNo:number;floorNo:number;mac:string;expiresAtSeconds:number;allowLockOut:false};
  /** 预览时读到的卡内内容指纹（见 `stationQueue.ts`）。确认时在排队槽位里重新读一次比对，
   *  不一致就 `card_changed` 零写——防止同一张卡被两个窗口先后写入、后写覆盖前写。 */
  expectCardState?: string;
  port: string;
  hotelInfo: string;
  expectedCardId: string;
  confirmReplace: true;
  room: { buildNo: number; floorNo: number; mac: string; expiresAtSeconds: number; allowLockOut: false };
};

export function validateRoomCardWrite(input: RoomCardWrite, nowMs = Date.now()): void {
  const r = input.room;
  const old=input.expectedCurrentRoom;
  if(old&&(!Number.isSafeInteger(old.expiresAtSeconds)||old.expiresAtSeconds<=0||old.expiresAtSeconds>=r.expiresAtSeconds
    ||old.buildNo!==r.buildNo||old.floorNo!==r.floorNo||old.mac.toLowerCase()!==r.mac.toLowerCase()||old.allowLockOut!==false))
    throw new Error('Invalid renewal guard');
  if (input.confirmReplace !== true || !/^[a-zA-Z0-9]{1,64}$/.test(input.expectedCardId)
      || !/^COM[1-9][0-9]{0,2}$/.test(input.port) || Number(input.port.slice(3)) > 256 || !input.hotelInfo.trim()
      || !r || !Number.isInteger(r.buildNo) || r.buildNo < 1 || r.buildNo > 254
      || !Number.isInteger(r.floorNo) || r.floorNo < 1 || r.floorNo > 255
      || !/^[a-fA-F0-9]{12}$/.test(r.mac) || /^(000000000000|ffffffffffff)$/i.test(r.mac)
      || !Number.isSafeInteger(r.expiresAtSeconds) || r.expiresAtSeconds <= Math.floor(nowMs / 1000)
      || r.expiresAtSeconds > 0xffffffff || r.allowLockOut !== false)
    throw new Error('Invalid local room-card write plan');
}
