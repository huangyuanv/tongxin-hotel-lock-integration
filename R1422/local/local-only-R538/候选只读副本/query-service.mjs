// Original product business seam: trusted memory callback only, never browser credentials.
export function createTongxinQueryService({catalog,now=Date.now,readonlyRunner}) {
  let session=null,revision=0;
  const clean=v=>typeof v==='string'?v.slice(0,120):'';
  return Object.freeze({
    async queryWithProvider(provider) {
      if(typeof readonlyRunner!=='function')throw Error('readonly-runner-not-connected');
      session=null;revision++;
      const result=await readonlyRunner({provider,includeRoomList:true,onRoomSession:input=>this.acceptRoomSession(input)});
      if(result?.state!=='real-room-list-page-consumed'){session=null;revision++;}
      return {state:result?.state||'query-unconfirmed',automaticRetry:false};
    },
    acceptRoomSession(input) {
      if(!input||!Array.isArray(input.rows)||input.rows.length>50||!Number.isSafeInteger(input.expiresAt)||input.expiresAt<=now()||typeof input.runId!=='string')throw Error('invalid-trusted-room-session');
      // No token, raw identifiers, authorization list or arbitrary vendor fields cross this seam.
      session={expiresAt:input.expiresAt,rows:input.rows.map(r=>({roomName:clean(r?.roomName),houseName:clean(r?.houseName),buildingName:clean(r?.buildingName),floorName:clean(r?.floorName)}))};revision++;
    },
    clearSession(){session=null;revision++;},
    async listRooms() {
      const data=await catalog();
      if(!data||data.source!=='本软件独立建档'||data.hotelName!=='远为电子有限公司'||!Array.isArray(data.rooms)||data.rooms.length!==10||new Set(data.rooms.map(r=>r.roomNo)).size!==10||data.rooms.some(r=>!/^10[1-9]$|^110$/.test(r.roomNo)))throw Error('local-catalog-scope-unconfirmed');
      if(session&&session.expiresAt<=now()){session=null;revision++;}
      return {source:'本软件独立建档',hotelName:data.hotelName,machineName:clean(data.machineName),revision,
        vendorSession:session?'同欣本次查询第一页':'未接入有效同欣查询会话',wholeListVerified:false,writesEnabled:false,
        rooms:data.rooms.map(r=>({roomNo:r.roomNo,localStatus:clean(r.status),occupancy:'未接入入住记录',
          historicalLockEvidence:(data.lockObservations||[]).some(o=>o.roomNo===r.roomNo),
          vendorCandidates:session?session.rows.filter(v=>v.roomName===r.roomNo):[],mappingConfirmed:false}))};
    }
  });
}
