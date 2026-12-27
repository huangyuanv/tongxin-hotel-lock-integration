// Adapts a privately scoped controlled session to the deferred bridge.
// Caller owns session creation, credential lifetime and durable persistence.
export function wrapControlledSession(session, validUntil, now=Date.now) {
 if(!session||typeof session.readGuestCard!=='function'||typeof session.resolvePrepared!=='function'||!Number.isSafeInteger(validUntil)||validUntil<=now())throw Error('controlled-session-unavailable');
 let closed=false;
 return Object.freeze({validUntil,
  async readGuestCard(input,confirmation,recheck){
   if(closed||now()>=validUntil||confirmation!=='READ_CURRENT_GUEST_CARD'||typeof recheck!=='function')throw Error('controlled-session-unavailable');
   await recheck();
   const result=await session.readGuestCard(input,confirmation,async()=>{if(closed||now()>=validUntil)throw Error('controlled-session-unavailable');await recheck();if(closed||now()>=validUntil)throw Error('controlled-session-unavailable')});
   await recheck();if(closed||now()>=validUntil)throw Error('controlled-session-unavailable');
   return result;
  },
  async resolvePrepared(input){if(closed||now()>=validUntil)throw Error('controlled-session-unavailable');return session.resolvePrepared(input)},
  close(){if(!closed){closed=true;session.close?.()}}
 });
}
