import {observedRead} from './R73/observed-read.mjs';
export function selectRead(options,ports,original){
 if(options.diagnosticOnly!==true)return original(options,ports);
 return observedRead(options,ports,options.recordBinding);
}
