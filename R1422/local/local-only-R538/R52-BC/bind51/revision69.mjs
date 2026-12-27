export function revision69(v){
 if(typeof v==='string'&&/^[1-9][0-9]{0,15}$/.test(v))v=Number(v)
 if(typeof v==='bigint'&&v>0n&&v<=BigInt(Number.MAX_SAFE_INTEGER))v=Number(v)
 if(!Number.isSafeInteger(v)||v<1)throw Error('invalid-revision')
 return v
}
