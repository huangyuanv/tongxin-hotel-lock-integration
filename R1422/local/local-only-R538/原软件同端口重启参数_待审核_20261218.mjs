// Explicit local continuation only. Zero retains the default ephemeral port.
export function resolveOriginalProductPort(args){
 if(!Array.isArray(args)||args.some(v=>typeof v!=='string'))throw Error('startup-arguments-invalid');
 const values=args.filter(v=>v.startsWith('--reviewed-original-port'));
 if(values.length===0)return 0;
 if(values.length!==1||values[0]!=='--reviewed-original-port=14539')throw Error('reviewed-original-port-invalid');
 return 14539;
}
