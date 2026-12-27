/** 入住、清洁、设备维护分别记录；未建档不推定为可售。 */
export type HousekeepingState='unknown'|'clean'|'dirty';
export type SaleState='unknown'|'available'|'occupied'|'dirty'|'maintenance'|'disabled';
export function roomSaleState(input:{roomStatus:'normal'|'out_of_service'|'disabled';occupied:boolean;housekeeping:HousekeepingState}):SaleState{
 if(input.roomStatus==='disabled')return 'disabled';
 if(input.roomStatus==='out_of_service')return 'maintenance';
 if(input.occupied)return 'occupied';
 return input.housekeeping==='clean'?'available':input.housekeeping==='dirty'?'dirty':'unknown';
}
/** 明确时区并拒绝日期自动进位，避免不同电脑保存为不同入住时刻。 */
function parseStayTime(value:string):number{
 const match=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
 if(!match)throw Error('invalid_stay_dates');
 const year=Number(match[1]),month=Number(match[2]),day=Number(match[3]),hour=Number(match[4]),minute=Number(match[5]),second=Number(match[6]??0);
 const leap=year%4===0&&(year%100!==0||year%400===0),days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
 if(year<1||month<1||month>12||day<1||day>days[month-1]!||hour>23||minute>59||second>59)throw Error('invalid_stay_dates');
 const zone=match[8]!;if(zone!=='Z'){const zh=Number(zone.slice(1,3)),zm=Number(zone.slice(4));if(zh>14||zm>59||(zh===14&&zm!==0))throw Error('invalid_stay_dates');}
 const stamp=Date.parse(value);if(!Number.isFinite(stamp))throw Error('invalid_stay_dates');return stamp;
}
export function validateStay(input:{guestLabel:string;arrival:string;departure:string}){
 const guestLabel=input.guestLabel.trim();
 if(!guestLabel||guestLabel.length>64)throw Error('invalid_guest_label');
 const arrival=parseStayTime(input.arrival),departure=parseStayTime(input.departure);
 if(departure<=arrival)throw Error('invalid_stay_dates');
 return {guestLabel,arrival:new Date(arrival).toISOString(),departure:new Date(departure).toISOString()};
}
/**
 * 续住只提交「新的离店时刻」，这里只负责形状/时区/日历合法性并归一为 ISO。
 *
 * 刻意**不**在这里比较新旧先后：旧离店时刻是库里的权威值，必须由同一条事务里
 * 锁住活跃入住后做数值比较，否则「先查后写」中间可以插入一次退房或另一次续住，
 * 两次续住各自都与过期快照比较成功，结果反而把离店时刻改短。
 */
export function normalizeDeparture(value:string):string{
 const departure=parseStayTime(value);
 return new Date(departure).toISOString();
}
