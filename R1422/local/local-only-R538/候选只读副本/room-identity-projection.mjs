const own=(o,k)=>{const d=o&&Object.getOwnPropertyDescriptor(o,k);if(!d||!Object.hasOwn(d,'value'))throw Error('private-room-page-invalid');return d.value;};
const text=x=>typeof x==='string'&&x.trim().length>0&&x.length<=256&&!/[\u0000-\u001f\u007f-\u009f]/u.test(x);
export function captureRoomIdentityPage(input){
 if(!input||Object.getPrototypeOf(input)!==Object.prototype||Reflect.ownKeys(input).length!==2)throw Error('private-room-page-invalid');
 const startNum=own(input,'startNum'),getNum=own(input,'getNum');
 if(!Number.isSafeInteger(startNum)||startNum<0||startNum>2147483647||!Number.isSafeInteger(getNum)||getNum<1||getNum>50||startNum%getNum!==0)throw Error('private-room-page-invalid');
 return Object.freeze({startNum,getNum});
}
// Never retain raw rows or secret-bearing fields. This is identity discovery, not lock/tenant authority or execution scope.
export function projectRoomIdentityPage(raw,page){
 if(own(raw,'method')!=='apartmentRoomList'||own(raw,'resultCode')!==0)throw Error('private-room-page-invalid');
 const data=own(raw,'data'),listSum=own(data,'listSum'),totalPages=own(data,'totalPages'),list=own(data,'list');
 if(!Number.isSafeInteger(listSum)||listSum<0||listSum>2147483647||!Number.isSafeInteger(totalPages)||totalPages!==Math.ceil(listSum/page.getNum)||!Array.isArray(list)||list.length!==Math.max(0,Math.min(page.getNum,listSum-page.startNum))||page.startNum>listSum)throw Error('private-room-page-invalid');
 const ids=new Set(),locations=new Set(),labels=new Map();
 const items=list.map(row=>{
  const out={};for(const k of ['roomId','roomName','floorId','floorName','buildingId','buildingName']){const v=own(row,k);if(!text(v))throw Error('private-room-page-invalid');out[k]=v;}
  for(const k of ['houseId','houseName']){const d=Object.getOwnPropertyDescriptor(row,k);if(!d||d.value===null){out[k]=null;continue;}if(!Object.hasOwn(d,'value')||!text(d.value))throw Error('private-room-page-invalid');out[k]=d.value;}
  if((out.houseId===null)!==(out.houseName===null))throw Error('private-room-page-invalid');
  const location=JSON.stringify([out.houseId,out.buildingId,out.floorId,out.roomName]);if(ids.has(out.roomId)||locations.has(location))throw Error('private-room-page-invalid');ids.add(out.roomId);locations.add(location);
  for(const [id,label]of [[JSON.stringify(['building',out.houseId,out.buildingId]),out.buildingName],[JSON.stringify(['floor',out.buildingId,out.floorId]),out.floorName]]){if(labels.has(id)&&labels.get(id)!==label)throw Error('private-room-page-invalid');labels.set(id,label);}
  return Object.freeze(out);
 });
 return Object.freeze({method:'apartmentRoomList',contentVersion:'1.2',startNum:page.startNum,getNum:page.getNum,listSum,totalPages,items:Object.freeze(items),hasMore:page.startNum+items.length<listSum,scope:'authenticated-authorized-tenant-identity-page',localMappingCreated:false,deviceConnectionVerified:false,executionEnabled:false});
}
