export function terminalState(input,output){
 if(input?.isTTY!==true||output?.isTTY!==true)return 'tty-missing';
 if(typeof input.setRawMode!=='function')return 'raw-mode-missing';
 if(input.destroyed||input.readableEnded||input.readable===false)return 'input-closed';
 if(output.destroyed||output.writableEnded||output.writable===false)return 'output-closed';
 if(!['on','removeListener','resume','pause'].every(k=>typeof input[k]==='function'))return 'input-interface-incomplete';
 if(typeof output.write!=='function')return 'output-write-missing';
 return 'capabilities-present-not-interaction-proof';
}
export function diagnostic(login,report,input=process.stdin,output=process.stdout){
 function record(stage){try{report({stage,reason:terminalState(input,output)})}catch{}}
 record('adapter-created');
 return async function(...args){
  record('adapter-entered');
  return login(...args);
 };
}

