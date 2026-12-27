import {describeObservedPrewriteScope as project} from '../local-only-R538/写前授权范围待证_隔离草案_20261218/写前范围待证门禁_未接线.mjs'
export function summarize(raw){
 const o=project(raw)
 return Object.freeze({kind:!o.cardTypePresent?'unknown':o.cardTypeIsGuestWhenPresent?'guest':'other',
 scope:o.state,count:o.observedEntryCount,writeAuthorized:false,automaticRetry:false})
}
