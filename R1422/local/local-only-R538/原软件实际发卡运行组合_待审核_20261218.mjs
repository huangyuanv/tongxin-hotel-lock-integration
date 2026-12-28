import {attach as attachSelection} from '../R1124/plan.mjs';
function confirmationDetail(i,stay,ref){
 return {evidenceRef:ref,confirmation:{schema:1,hotelId:i.hotelId,roomId:i.roomId,actorId:i.actorId,sessionId:i.sessionId,operationId:i.operationId,localIssuerId:i.localIssuerId,stayId:stay.stayId,revision:stay.revision,policyRevision:1}}
}
async function readConfirmedStayInTransaction(db,i){
 if(typeof db.transactionRef!=='symbol')throw Error('transaction-required')
 const rows=await db.query("SELECT l.detail_json,l.request_id FROM dbo.audit_log l WITH(HOLDLOCK) WHERE l.hotel_id=@hotelId AND l.actor_credential_id=@actorId AND l.action=N'card.policy_confirm' AND l.target_type=N'card-operation' AND l.target_id=@operationId AND l.result=N'success'",{hotelId:i.hotelId,actorId:i.actorId,operationId:i.operationId})
 if(!Array.isArray(rows)||rows.length!==1)throw Error('confirmation-ambiguous')
 const {detail_json,request_id}=rows[0],c=JSON.parse(detail_json)?.confirmation
 const keys=['hotelId','roomId','actorId','sessionId','operationId','localIssuerId']
 if(!c||c.schema!==1||c.policyRevision!==1||!request_id||typeof c.stayId!=='string'||!c.stayId||!Number.isSafeInteger(c.revision)||c.revision<1||keys.some(k=>i[k]==null||c[k]!==i[k])||JSON.stringify(confirmationDetail(i,c,request_id))!==detail_json)throw Error('confirmation-unverified')
 const id=Object.fromEntries(keys.map(k=>[k,i[k]]))
 return Object.freeze({...id,transactionRef:db.transactionRef,confirmed:true,stayId:c.stayId,revision:c.revision,policySnapshot:Object.freeze({...id,cardPolicyEvidenceRef:request_id,cardPolicyRevision:c.policyRevision})})
}
import {transactionAudit} from '../R771/owner.mjs'
import {outcomeDigest} from '../R659/bind.mjs'
import {takeOperation} from '../R634/channel.mjs';
import {makeInspection} from './inspection/R537/compose.mjs'
import {singleIssuerGuard} from "./diag/guard81.mjs";
import {makeDiagnostic} from "./diag/compose.mjs";
import {hostChecks} from "./diag/host.mjs";
import {sources69} from './R52-BC/bind51/sources69.mjs';
import {dispatch61} from './R52-BC/bind51/dispatch61.mjs';
import {binding60} from './R52-BC/bind51/binding60.mjs';
import {observationWindow,resetObservation,observeReply} from './R52-BC/window48.mjs';
import {transactionalStatus} from './R52-BC/wire26/status.mjs';
import {request as httpsRequest} from 'node:https';
import {createAccountBoundIssuerCapabilityService} from './账号绑定单房私有能力_待审核_20261218.mjs';
import {createAccountScopePersistence} from './账号范围真实持久来源_待审核_20261218.mjs';
import {createC02TransactionRunner} from './本机C02提交确认事务_待审核_20261218.mjs';
import {createCommittedSingleRoomSource} from './提交后单房SQL来源_待审核_20261218.mjs';
import {createSqlTrustedReadPersistence} from './可信读卡持久化_隔离待审_20261218/可信读卡SQL适配器_待审核.mjs';
import {createManufacturerIssueHost} from './真实厂家发卡组合_待审核_20261218.mjs';
import {createRoomPolicyEvidenceService} from './候选只读副本/room-policy-evidence-service.mjs';
import {createRoomPolicyPreparationPort} from './候选只读副本/room-policy-preparation-port.mjs';
import {createSqlRoomPolicyResolverPorts} from './候选只读副本/sql-room-policy-resolver-ports.mjs';
import {createFixedCardWriteTransport} from './候选只读副本/fixed-card-write-transport.mjs';
import {createOperationPrerequisitePersistence} from './同op锁确认与选机持久适配_待审核_20261218.mjs';
import {createPersistSendExpectationInTransaction,create101IssueReconciliationPort} from './101制卡读回与核验关闭_隔离草案_20261218/101核验关闭私有端口_待独审.mjs';
import {createOriginalReconciliationAuthorization} from './原软件核验结算权限与审计_待审核_20261218.mjs';
// Plug these ports into the ORIGINAL createTongxinProductApp, not a separate card app.
import {makeLoginGuard} from './R52-BC/bind51/guard62.mjs';
import {confirmLogin} from './R52-BC/publish17/confirm.mjs';
import {freezeLoginWindow} from './R52-BC/publish16/window13.mjs';
import {scopedRead} from './R52-BC/publish16/scope14.mjs';
export function createOriginalSoftwareCardComposition({linkReceiptInTransaction,onBindingObservation,onEmployeeStage90,enablePreparationOnly=false,enableBindingRead=false,bindingOnly=false,sql,pool,makeReadDevice,hotelId,roomId,localIssuerId,readConfirmedMapping,loginWithLocalMaskedInput,procedureHashes,onSafeAuthenticationStatus=()=>{},request=fetch,writeRequest=httpsRequest,allowPhysicalExecution=false,clock=Date.now}={}){
 if(![hotelId,roomId,localIssuerId].every(n=>Number.isSafeInteger(n)&&n>0)||[readConfirmedMapping,loginWithLocalMaskedInput,onSafeAuthenticationStatus,request,writeRequest,clock].some(f=>typeof f!=='function'))throw Error('explicit-software-configuration-required');
 if(typeof bindingOnly!=='boolean'||(bindingOnly&&(enableBindingRead!==true||allowPhysicalExecution!==false)))throw Error('binding-only-configuration-conflict');
 const contexts=new Map(),owners=new WeakMap();let ports=null,closed=false;
 const exclusiveLogin=singleIssuerGuard(makeLoginGuard());
 const runTransaction=createC02TransactionRunner({sql,pool,clock});
 const privateInput=i=>{
  if(!i||typeof i!=='object'||!Number.isSafeInteger(localIssuerId)||localIssuerId<1)throw Error('issuer-selection-changed');
  const d=Object.getOwnPropertyDescriptor(i,'localIssuerId');
  if(d?(!Object.hasOwn(d,'value')||d.value!==localIssuerId):('localIssuerId' in i))throw Error('issuer-selection-changed');
  return Object.freeze({hotelId:i.hotelId,roomId:i.roomId,actorId:i.actorId,sessionId:i.sessionId,operationId:i.operationId,localIssuerId});};
 const currentLease=i=>{if(closed||!ports)return {active:false,epoch:0};return ports.currentEmployeeLease(i)};
 const bindingSources=enableBindingRead===true?sources69({recordBinding:onBindingObservation,runTransaction,makeReadDevice,hotelId,roomId,localIssuerId,contexts,currentLease,clock,isClosed:()=>closed}):undefined;
 const employee=async i=>{
  let stage='closed'
  const fail=()=>{throw Error('current-room-employee-required')}
  try{
   if(closed)fail()
   stage='ports'
   if(!ports)fail()
   stage='scope'
   if(i.hotelId!==hotelId||i.roomId!==roomId)fail()
   stage='employee-check'
   if((await ports.currentEmployee(i))?.authenticated!==true){stage='employee-unconfirmed';fail()}
   stage='lease'
   if(currentLease(i)?.active!==true)fail();return true
  }catch(error){
   try{if(typeof onEmployeeStage90==='function')Promise.resolve(onEmployeeStage90(stage)).catch(()=>{})}catch{}
   throw error
  }
 };
 const checked=attachSelection({selectedFor:async(session,i)=>{await employee(i);return localIssuerId},grantSelectedFor:async(session,i)=>{await employee(i);return localIssuerId}},readConfirmedMapping,employee,clock);
 const context=async raw=>{
  const i=privateInput(raw);await employee(i);if(closed)throw Error('issuer-closed');const key=JSON.stringify([i.hotelId,i.actorId,i.sessionId]);
  let c=contexts.get(key);if(c)return c;
  c={identity:{hotelId:i.hotelId,actorId:i.actorId,sessionId:i.sessionId},scopeDeclared:false,authenticated:false,authenticationExpiresAt:0,authenticationLeaseEpoch:null};
  const transport=bindingOnly?null:createFixedCardWriteTransport({enabled:true,requestImpl:(...args)=>{if(allowPhysicalExecution!==true||closed)throw Error('physical-card-execution-disabled');return writeRequest(...args)}});
  const windowProof=reservationWindow(clock);c.windowProof=windowProof;const persistTrustedRead=bindingOnly?undefined:createSqlTrustedReadPersistence({enabled:true,sql,pool,approvedDefinitionHash:procedureHashes.persistRead,now:clock});
  c.host=createAccountBoundIssuerCapabilityService({request,onSafeAuthenticationStatus,readConfirmedMapping:async j=>{if(!c.authenticated)throw Error('local-manufacturer-login-required');return readConfirmedMapping(j)},assertCurrentEmployee:employee,clock,controlledCardSources:bindingOnly?undefined:{
   currentOperation:async raw=>takeOperation(await c.source.readSnapshot(privateInput(raw))),
   preflightTrustedRead:signal=>persistTrustedRead.preflight(signal),currentCardLease:currentLease,writeRequest:(...args)=>transport.request(...args),persistTrustedRead:bindingOnly?undefined:(input,signal)=>{windowProof.consume(privateInput(input),input.readStartedAt);return persistTrustedRead(input,signal)}
  }});
  c.preparing=new Map();c.scope=createAccountScopePersistence({assertScope:(j,s)=>{c.preparing.get(j.operationId)?.();return checked.assertScope(j,s)},runTransaction,hostFor:async()=>c.host,clock});
  c.prerequisites=createOperationPrerequisitePersistence({hostFor:async()=>c.host,readConfirmedMapping,clock});
  c.evidence=createRoomPolicyEvidenceService({enabled:true,runTransaction,readTrustedRoomEvidence:c.scope.readTrustedRoomEvidence,clock});
  const resolvers=createSqlRoomPolicyResolverPorts({enabled:true,assertTransaction:db=>typeof db.transactionRef==='symbol',resolveTrustedEvidence:c.evidence.resolveTrustedEvidence,clock});
  c.source=createCommittedSingleRoomSource({enabled:true,sql,pool,...resolvers,readConfirmedStayInTransaction,transactionAudit,outcomeDigest,linkReceiptInTransaction,currentPrivateBinding:j=>c.scope.currentCommittedBinding(privateInput(j)),currentHostLease:currentLease,lifecycleHashes:{acquire:procedureHashes.acquire,sendIntent:procedureHashes.sendIntent,result:procedureHashes.result},persistSendExpectationInTransaction:createPersistSendExpectationInTransaction({definitionHash:procedureHashes.capture}),resolveTrustedDetailInTransaction:c.scope.resolveTrustedDetailInTransaction,reservationBinding:c.prerequisites.reservationBinding,finalizePrerequisitesInTransaction:checked.wrap(c.prerequisites),assertPrerequisitesCurrent:c.prerequisites.assertCurrent,clock});
  c.tracking=attachReservationTracking(c);const assertReconciliationCurrent=j=>{const lease=currentLease(j);if(closed||j.hotelId!==hotelId||j.actorId!==c.identity.actorId||j.sessionId!==c.identity.sessionId||lease?.active!==true)throw Error('current-reconciliation-context-required')};
  c.authorization=createOriginalReconciliationAuthorization({transaction:runTransaction,assertCurrent:assertReconciliationCurrent,cancelDefinitionHash:procedureHashes.cancel,clock});
  const manufacturerReadbackGuard=j=>{const lease=currentLease(j);if(closed||!c.authenticated||c.authenticationExpiresAt<=clock()||lease?.active!==true||lease.epoch!==c.authenticationLeaseEpoch)throw Error('current-manufacturer-login-required')};
  const readbackHost={withFreshCardAuthorizationReadback:async(j,confirmation,assertAction,consume)=>{
   if(allowPhysicalExecution!==true)throw Error('physical-card-execution-disabled');
   await employee(j);manufacturerReadbackGuard(j);
   return c.host.withFreshCardAuthorizationReadback(j,confirmation,async()=>{manufacturerReadbackGuard(j);await assertAction();manufacturerReadbackGuard(j)},consume);
  },assertFreshReadbackCurrent:(j,e)=>{manufacturerReadbackGuard(j);return c.host.assertFreshReadbackCurrent(j,e)}};
  c.reconciliation=create101IssueReconciliationPort({enabled:true,transaction:runTransaction,host:readbackHost,assertPermission:c.authorization.assertPermission,auditEnd:c.authorization.auditEnd,auditReadback:c.authorization.auditReadback,assertCurrent:c.authorization.assertCurrent,definitionHashes:{capture:procedureHashes.capture,record:procedureHashes.recordReadback,close:procedureHashes.closeVerified},cancelUnsent:c.authorization.cancelUnsent,clock});
  c.preparation=createRoomPolicyPreparationPort({enabled:true,prepareEvidence:c.evidence.prepare,confirmEvidence:c.evidence.confirm,resolveTrustedEvidence:c.evidence.resolveTrustedEvidence,resolveIssuerSelection:async j=>{await employee(j);return {localIssuerId,currentPrivateBinding:k=>c.host.currentPrivateBinding(privateInput(k))}},clock});
  c.close=()=>{c.tracking.retire();windowProof.retire();c.source.close();c.host.close();c.evidence.close();c.preparation.close();transport?.close()};
  contexts.set(key,c);return c;
 };
 const runtimeReadyForReservation=()=>false;const issueHost=createManufacturerIssueHost({now:clock,getAuthenticatedHost:async raw=>{
  if(allowPhysicalExecution!==true)throw Error('physical-card-execution-disabled');if(!runtimeReadyForReservation())throw Error('prewrite-scope-contract-unverified-no-send');const i=privateInput(raw),c=await context(i);
  if(!c.authenticated)throw Error('local-manufacturer-login-required');
  await c.tracking.remember(i);
  return {getTrustedResponseSession:()=>c.host.getTrustedResponseSession(i),getControlledSingleRoomCardSession:()=>c.tracking.controlled(i)};
 },commitDispatch:async(raw,op,digest)=>{const i=privateInput(raw),c=await context(raw);await c.host.withScopeEvidence(i,s=>s);return c.source.commitBoundDispatch(i,op,digest)},bindResult:(raw,p,receipt,record)=>{const c=contexts.get(JSON.stringify([raw.hotelId,raw.actorId,raw.sessionId]));if(!c)throw Error('audit-context-missing');const source=c.source;
 return source.bindResult(raw,p,receipt,async(held,event)=>{
 const live=contexts.get(JSON.stringify([held.hotelId,held.actorId,held.sessionId]))
 if(live!==c||live.source!==source)return false
 return await source.recordOutcome(held,event)===true
 })},recordOutcome:async(raw,event)=>{const c=contexts.get(JSON.stringify([raw.hotelId,raw.actorId,raw.sessionId]));return c?c.source.recordOutcome(raw,event):false}});
 const existingRegistrationSnapshot=async(i,c)=>{
  const step46=observationWindow(c,i,contexts,currentLease,clock);  await step46(()=>employee(i));const mapping=await step46(()=>readConfirmedMapping(i)),trusted=await step46(()=>c.host.getTrustedResponseSession(i)),binding=await step46(()=>c.host.currentPrivateBinding(i));await step46(()=>employee(i));
  if(mapping.hotelId!==hotelId||mapping.roomId!==roomId||mapping.localIssuerId!==localIssuerId||mapping.roomNo!=='101'||binding.vendorIssuerId!==mapping.vendorIssuerId||binding.deviceSeq!==mapping.deviceSeq||trusted.expiresAt<=clock())throw Error('existing-registration-unconfirmed');
  return Object.freeze({snapshotOnly:true,registrationAuthorized:false,executionEnabled:false,state:'local-registration-observed',existingRegistrationVerified:true,evidenceRef:trusted.sessionRef,expiresAt:trusted.expiresAt,vendorIssuerId:binding.vendorIssuerId,deviceSeq:binding.deviceSeq,cloudStateAtObservation:'unknown',existingRegistration:Object.freeze({hotelId,roomId,roomNo:mapping.roomNo,localIssuerId,vendorIssuerId:binding.vendorIssuerId,deviceSeq:binding.deviceSeq})});
 };
 const previewBlock=(phase,room)=>closed?'tongxin_preview_disabled':phase==='prepare'&&room===roomId&&enablePreparationOnly===true&&bindingOnly===true&&enableBindingRead===true&&allowPhysicalExecution===false?undefined:allowPhysicalExecution!==true?'tongxin_preview_disabled':!runtimeReadyForReservation()?'tongxin_preview_scope_hold':undefined;
 return Object.freeze({
  previewBlock,issueReconciliation:Object.freeze({
   readback:async(i,op,confirmation)=>(await context({...i,roomId,operationId:op})).reconciliation.readback(i,op,confirmation),
   close:async(i,op,confirmation)=>(await context({...i,roomId,operationId:op})).reconciliation.close(i,op,confirmation),
   cancelUnsent:async(i,op,confirmation)=>(await context({...i,roomId,operationId:op})).reconciliation.cancelUnsent(i,op,confirmation)
  }),
  makeInspection(access){
    if(!ports||typeof bindingOnly!=='boolean'||typeof allowPhysicalExecution!=='boolean'||(bindingOnly&&allowPhysicalExecution))throw Error('inspection-config')
    if(!bindingOnly)return (function noInspection(){
 return Object.freeze({entry:undefined,wrap:handler=>handler})
})()
    return makeInspection({hotelId,roomId,localIssuerId,access,employee,currentLease,currentEmployee:i=>ports.currentEmployee(i),
     confirmedMapping:readConfirmedMapping,
     live(i){
      const c=contexts.get(JSON.stringify([i.hotelId,i.actorId,i.sessionId]))
      const lease=currentLease(i)
      return !closed&&c?.scopeDeclared===true&&c.authenticated===true&&Number.isSafeInteger(c.authenticationExpiresAt)&&c.authenticationExpiresAt>clock()&&lease.active===true&&lease.epoch===c.authenticationLeaseEpoch
     },
     inspect(i,signal,run){
      const c=contexts.get(JSON.stringify([i.hotelId,i.actorId,i.sessionId]))
      return exclusiveLogin(c,()=>c.host.inspectOnly(i,signal,run))
     }})
   },
   issueHostFactory(p){if(ports)throw Error('software-ports-already-attached');ports=p;return issueHost},
  evidencePreparation:{prepare:async i=>{if(bindingOnly&&(closed||enablePreparationOnly!==true||i?.mode!=='PREPARE_ONLY'||i?.roomId!==roomId||i?.hotelId!==hotelId))throw Error('preparation-only-denied');const c=await context(i),id=i.operationId;
   if(c.preparing.has(id))throw Error('preparation-in-flight');
   const check=pinPreparationLease(c,i,currentLease,clock,()=>!closed);
   c.preparing.set(id,check);
   try{
    const prepared=await c.preparation.prepare(i);
    check();owners.set(prepared.handle,c);
    return Object.freeze({...prepared,assertCurrent:check,expiresAt:Math.min(prepared.expiresAt,c.authenticationExpiresAt)});
   }finally{c.preparing.delete(id)}},confirm:async(handle,confirmation)=>{
   // Handles remain private to their originating context; a WeakMap owner is supplied below.
   if(bindingOnly||closed)throw Error('binding-confirm-disabled');const owner=owners.get(handle);if(!owner)throw Error('preparation-owner-required');return owner.preparation.confirm(handle,confirmation)
  }},
  issuerSelectionRead:checked.selection,
  // Private server ports only. No HTTP route or automatic physical read is installed.
  async withFreshCardAuthorizationReadback(raw,confirmation,assertAction,consume){
   if(allowPhysicalExecution!==true||typeof assertAction!=='function'||typeof consume!=='function')throw Error('explicit-private-readback-required');
   const i=privateInput(raw),c=await context(i);
   const assertReadbackAction=async()=>{await employee(i);const lease=currentLease(i);if(!c.authenticated||c.authenticationExpiresAt<=clock()||lease?.epoch!==c.authenticationLeaseEpoch)throw Error('current-readback-login-required');await assertAction()};
   await assertReadbackAction();return c.host.withFreshCardAuthorizationReadback(i,confirmation,assertReadbackAction,consume);
  },
  assertFreshReadbackCurrent(raw,evidence){
   const i=privateInput(raw),c=contexts.get(JSON.stringify([i.hotelId,i.actorId,i.sessionId])),lease=currentLease(i);
   if(!c||!c.authenticated||c.authenticationExpiresAt<=clock()||lease?.active!==true||lease.epoch!==c.authenticationLeaseEpoch)throw Error('current-readback-context-required');
   return c.host.assertFreshReadbackCurrent(i,evidence);
  },
  physicalEvidence:{confirmCurrent:async({identity,handle,selectedLocalIssuerId})=>{const i=privateInput(identity),c=await context(i);if(selectedLocalIssuerId!==localIssuerId)throw Error('issuer-selection-changed');const e=await c.scope.ensureForOperation(i);c.host.assertScopeCurrent(i,e.scope);return c.prerequisites.confirmCurrent({identity:i,handle,selectedLocalIssuerId})}},
  issuerDiagnostic:bindingSources?makeDiagnostic(hostChecks({
   runTransaction,makeReadDevice,hotelId,roomId,localIssuerId,contexts,currentLease,clock,isClosed:()=>closed,exclusiveLogin,recordBinding:onBindingObservation
  })):undefined,
  currentIssuerBinding:bindingSources?binding60({contexts,exclusiveLogin,now:clock,
   snapshot:async(c,s,signal)=>{
    const i={...s,roomId,localIssuerId}
    if(closed||!c.authenticated){
     try{Promise.resolve(onBindingObservation?.({authStage:closed?'service-closed':'manufacturer-unconfirmed'})).catch(()=>{})}catch{}
     throw Error(closed?'current-binding-not-authorized':'manufacturer-auth-unconfirmed')
    }
    const x=await bindingSources.snapshot(c,s,signal),lease=currentLease(i)
    if(closed||!c.authenticated||c.authenticationExpiresAt<=clock()||!Number.isSafeInteger(c.authenticationExpiresAt)||lease?.active!==true||lease.epoch!==c.authenticationLeaseEpoch||x.epoch!==lease.epoch||x.roomId!==roomId||x.localIssuerId!==localIssuerId)throw Error('current-binding-not-authorized')
    return {...x,expiresAt:Math.min(c.authenticationExpiresAt,x.expiresAt)}
   },readBinding:dispatch61({contexts,currentLease,clock,isClosed:()=>closed,roomId,localIssuerId,sources:bindingSources})}):undefined,
  existingIssuerConfirmation:{http:async(session,body,step)=>{
   const i=privateInput({hotelId:session.hotelId,roomId,actorId:session.credentialId,sessionId:session.sessionId,operationId:'00000000-0000-4000-8000-000000000001'});
   if(step==='status'){
    if(body?.confirmation!=='CHECK_LOCAL_REGISTRATION_ONLY'||typeof makeReadDevice!=='function')
     return {status:409,body:{error:'local-status-unavailable',automaticRetry:false}};
    await employee(i);
    const read=transactionalStatus({runTransaction,makeReadDevice,guard:exclusiveLogin,contexts,lease:currentLease,clock,hotelId,roomId,localIssuerId});
    return {status:200,body:await read(i)};
   }
   const c=await context(i);
   if(step==='scope'&&body.confirmation==='CONFIRM_MY_MANUFACTURER_ACCOUNT_FOR_CURRENT_HOTEL'){c.scopeDeclared=true;return {status:200,body:{accountScopeConfirmed:true,scopeSemantics:'human-confirmed-account-scope',manufacturerTenantIdVerified:false,accountScopePersistence:'process-memory-only'}}}
   if(step==='login'&&body.confirmation==='ALLOW_LOCAL_MANUFACTURER_LOGIN'&&c.scopeDeclared){
    return exclusiveLogin(c,async()=>{
    resetObservation(c);c.loginGeneration=Symbol();c.authenticated=false;c.authenticationExpiresAt=0;c.authenticationLeaseEpoch=null;
    const before=await ports.currentEmployee(i),initialLease=currentLease(i);
    if(before?.authenticated!==true||!Number.isSafeInteger(before.expiresAt)||before.expiresAt<=clock()||initialLease?.active!==true||!Number.isSafeInteger(initialLease.epoch))throw Error('current-login-employee-required');
    const verify=freezeLoginWindow(before,initialLease);
    const inScope=()=>!closed&&!!ports&&i.hotelId===hotelId&&i.roomId===roomId;
    const check=scopedRead(inScope,()=>ports.currentEmployee(i),()=>currentLease(i),clock,verify);
    return await confirmLogin({login:loginWithLocalMaskedInput,c,check,inScope,clock,currentLease:()=>currentLease(i)});
    });
   }
   if(step==='observe'&&body.confirmation==='READ_BOUND_ISSUER'&&c.authenticated)return exclusiveLogin(c,()=>observeReply(()=>existingRegistrationSnapshot(i,c)));
   return {status:409,body:{error:'existing-binding-only-explicit-step-required',automaticRetry:false}};
  }},
  close(){if(closed)return;closed=true;const pending=[...contexts.values()];contexts.clear();let failed=false;for(const c of pending){try{c.close()}catch{failed=true}}if(failed)throw Error('issuer-cleanup-incomplete')},
  runtimeReadiness(){
   const physicalExecutionConfigured=!closed&&bindingOnly===false&&allowPhysicalExecution===true;
   const manufacturerAuthenticated=!closed&&[...contexts.values()].some(c=>{const lease=currentLease(c.identity);return c.authenticated&&c.authenticationExpiresAt>clock()&&lease?.active===true&&lease.epoch===c.authenticationLeaseEpoch});
   // Display veto only. The room-specific previewBlock still decides each request.
   const evidencePreviewDisabled=previewBlock('prepare',roomId)!==undefined;
   return Object.freeze({evidencePreviewDisabled,reservationGate:"fixed-denial",writeScopeGate:"fixed-denial",hostConfigured:!closed,physicalExecutionConfigured,manufacturerAuthenticated,cardExecutionEnabled:false,prewriteBlock:closed?'host-closed':bindingOnly!==false?'binding-only':!physicalExecutionConfigured?'physical-disabled':'scope-contract-unverified',manufacturerConnection:'not-probed',hardwareConnectionVerified:false,automaticCardActions:false});
  },
  physicalExecutionConfigured:bindingOnly===false&&allowPhysicalExecution===true
 });
}

function reservationWindow(clock){let retired=false;
 const pending=new Map()
 const fields=['hotelId','roomId','actorId','sessionId','localIssuerId','operationId']
 function check(ok){if(!ok)throw Error('reservation-evidence-unavailable')}
 return Object.freeze({
  remember(i,r){check(!retired);check(typeof i.operationId==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(i.operationId));
   const now=clock()
   check(Number.isSafeInteger(now)&&Object.isFrozen(r)&&r.reserved===true&&r.automaticRetry===false&&fields.every(k=>i[k]!=null&&r[k]===i[k])&&Number.isSafeInteger(r.reservedAt)&&Number.isSafeInteger(r.expiresAt)&&r.reservedAt<=now+1&&r.expiresAt>now&&r.reservedAt<r.expiresAt)
   for(const [key,v] of pending)if(v.expiresAt<=now)pending.delete(key)
   check(!pending.has(i.operationId)&&pending.size<100)
   pending.set(i.operationId,r)
  },
  consume(i,start){check(typeof i.operationId==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(i.operationId));
   const r=pending.get(i.operationId),now=clock()
   check(r&&fields.every(k=>r[k]===i[k]))
   pending.delete(i.operationId)
   check(Number.isSafeInteger(now)&&Number.isSafeInteger(start)&&r.reservedAt<=start&&start<=now&&now<r.expiresAt)
  },
  retire(){retired=true;pending.clear()}
 })
}
// One instance per private host. Never infer rollback from a lost response.
function trackReservation(pre,reserve){
 const entries=new Map()
 const key=i=>JSON.stringify([i.hotelId,i.operationId.toLowerCase()])
 const owner=i=>JSON.stringify([i.hotelId,i.roomId,i.actorId,i.sessionId,i.localIssuerId,i.operationId])
 const find=i=>{const e=entries.get(key(i));if(!e||e.owner!==owner(i))throw Error('reservation-unavailable');return e}
 return Object.freeze({
 status(i){return find(i).state},
 review(i){const e=find(i);if(e.state!=='confirmed')throw Error('reservation-not-confirmed');return pre.assertCurrent(i)},
 async run(input){
 const i=Object.freeze({...input}),k=key(i)
 if(entries.has(k))throw Error('already-attempted-no-retry')
 const e={owner:owner(i),state:'pending'}
 entries.set(k,e)
 try{
 const before=pre.reservationBinding(i)
 const result=await reserve(i)
 if(result?.reserved!==true||result.automaticRetry!==false||owner(result)!==e.owner||result.nonceRef!==before.nonceRef||result.sourceRef!==before.sourceRef)throw Error('receipt-unknown')
 try{pre.assertCurrent(i)}catch(cause){e.state='receipt-context-ended';throw cause}
 e.state='confirmed'
 return result
 }catch(err){
 if(e.state!=='receipt-context-ended')e.state=err?.message==='source-transaction-denied-no-retry'?'denied':err?.message==='source-committed-context-ended-no-retry'?'committed-context-ended':'unknown'
 throw err
 }
 }
 })
}

function attachReservationTracking(c){
 const tracker=trackReservation(c.prerequisites,i=>c.source.reserveOperation(i))
 let retired=false;const consumed=new Set()
 return Object.freeze({
  async remember(i){if(retired)throw Error('host-retired');const receipt=await tracker.run(i);if(retired)throw Error('host-retired');c.windowProof.remember(i,receipt)},
  retire(){retired=true},async controlled(i){if(retired)throw Error('host-retired');
   const session=await c.host.getControlledSingleRoomCardSession(i);if(retired)throw Error('host-retired')
   if(!session||typeof session.readGuestCard!=='function'||typeof session.resolvePrepared!=='function')throw Error('controlled-session-unavailable')
   return Object.freeze({
    async readGuestCard(input,confirmation,recheck){
     if(confirmation!=='READ_CURRENT_GUEST_CARD'||typeof recheck!=='function'||(input?.localIssuerId!==undefined&&input.localIssuerId!==i.localIssuerId)||!['hotelId','roomId','actorId','sessionId','operationId'].every(k=>input?.[k]===i[k]))throw Error('read-context-invalid')
     if(retired)throw Error('host-retired');if(consumed.has(i.operationId))throw Error('read-already-attempted')
     consumed.add(i.operationId)
     tracker.review(i)
     const result=await session.readGuestCard(input,confirmation,recheck);if(retired)throw Error('host-retired');return result
    },
    async resolvePrepared(input){
     const check=()=>{if(retired||(input?.localIssuerId!==undefined&&input.localIssuerId!==i.localIssuerId)||!['hotelId','roomId','actorId','sessionId','operationId'].every(k=>input?.[k]===i[k]))throw Error('prepare-context-invalid')}
     check();const result=await session.resolvePrepared(input);check();return result
    }
   })
  },
  status(i){if(retired)throw Error('host-retired');return tracker.status(i)}
 })
}


export function pinPreparationLease(c,i,currentLease,clock,live){
 const generation=c.loginGeneration,epoch=c.authenticationLeaseEpoch,end=c.authenticationExpiresAt
 let last=0
 const check=()=>{
  const lease=currentLease(i),now=clock()
  if(!live()||typeof generation!=='symbol'||generation!==c.loginGeneration||c.scopeDeclared!==true||c.authenticated!==true||
   !Number.isSafeInteger(epoch)||c.authenticationLeaseEpoch!==epoch||lease?.active!==true||lease.epoch!==epoch||
   !Number.isSafeInteger(end)||end!==c.authenticationExpiresAt||!Number.isSafeInteger(now)||now<=0||now<last||now>=end)
   throw Error('local-manufacturer-login-required')
  last=now
 }
 check()
 return check
}