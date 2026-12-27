export function freezeLoginWindow(initial,lease){
 const startEnd=initial?.expiresAt,epoch=lease?.epoch;
 if(initial?.authenticated!==true||lease?.active!==true||![startEnd,epoch].every(Number.isSafeInteger))throw Error('invalid-initial-context');
 return function verify(current,live,now,result){
  const currentEnd=current?.expiresAt;
  const ends=[startEnd,currentEnd];
  if(arguments.length===4){
   if(result?.authenticated!==true)throw Error('unconfirmed');
   ends.push(result.expiresAt);
  }
  if(!Number.isSafeInteger(now)||current?.authenticated!==true||live?.active!==true||live.epoch!==epoch||
     !ends.every(t=>Number.isSafeInteger(t)&&t>now))throw Error('context-changed');
  return {end:Math.min(...ends),epoch};
 }
}
