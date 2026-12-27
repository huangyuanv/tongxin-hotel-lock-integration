// Pure configuration gate. Calling it performs no login, database or card operation.
export function resolveExplicitPhysicalSession({args=[],stdinIsTTY=false,stdoutIsTTY=false}={}){
 if(!Array.isArray(args)||args.some(a=>typeof a!=='string'))throw Error('explicit-session-arguments-invalid');
 const reviewed=args.includes('--reviewed-physical-session'),reuse=args.includes('--reuse-confirmed-101-local-record');
 if(reviewed!==reuse)throw Error('physical-session-requires-both-reviewed-and-confirmed-101-flags');
 if(reviewed&&(stdinIsTTY!==true||stdoutIsTTY!==true))throw Error('physical-session-requires-local-interactive-TTY');
 return Object.freeze({allowPhysicalExecution:reviewed&&reuse,allowLocalRecordCreation:reviewed&&reuse,automaticLogin:false,automaticCardRead:false,automaticCardWrite:false,manufacturerRebinding:false});
}
