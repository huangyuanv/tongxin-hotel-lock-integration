import {createSqlSingleRoomSources} from './sql-single-room-authority-policy.mjs';
// Server-private adapter for the two resolver ports of createSqlSingleRoomOperationSource.
// This does not supply a writer, evidence, SQL connection, permission or activation.
export function createSqlRoomPolicyResolverPorts({enabled=false,assertTransaction,resolveTrustedEvidence,clock=Date.now}={}){
 if(enabled!==true||typeof assertTransaction!=='function'||typeof resolveTrustedEvidence!=='function'||typeof clock!=='function')throw Error('room-policy-ports-unavailable');
 const resolvers=createSqlSingleRoomSources({enabled:true,assertTransaction,resolveTrustedEvidence,clock});
 const selections=new WeakMap();
 const fingerprint=i=>JSON.stringify([i.hotelId,i.roomId,i.actorId,i.sessionId,i.operationId,i.localIssuerId]);
 return Object.freeze({
  async resolveRoomAuthorityInTransaction(db,input,room){
   // Never reuse a selection handle across SQL transactions or parallel operations.
   if(selections.has(db))throw Error('room-policy-selection-already-consumed');
   const identity=fingerprint(input),entry={identity,selection:null};selections.set(db,entry);
   try{const handle=await resolvers.captureSelection(db,input);const selection=resolvers.forSelection(handle);
    const result=await selection.resolveRoomAuthorityInTransaction(db,input,room);entry.selection=selection;return result;
   }catch{throw Error('room-policy-selection-unavailable');}
  },
  async resolveCardPolicyInTransaction(db,input,stay){
   const entry=selections.get(db);if(!entry?.selection||entry.identity!==fingerprint(input))throw Error('room-policy-selection-unavailable');
   const selection=entry.selection;entry.selection=null;
   return selection.resolveCardPolicyInTransaction(db,input,stay);
  }
 });
}
