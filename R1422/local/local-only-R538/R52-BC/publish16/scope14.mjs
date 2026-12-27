export function scopedRead(inScope,read,lease,clock,verify){
 return async function(...result){
  if(!inScope())throw Error('scope-changed');
  const current=await read();
  if(!inScope())throw Error('scope-changed');
  return verify(current,lease(),clock(),...result);
 };
}
