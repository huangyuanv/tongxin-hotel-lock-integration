import {verify101AuthorizationReadback as verify} from '../local-only-R538/101授权读回纯校验_待审核_20261218.mjs'
// Internal comparison only. No persistence or close capability.
export function compareForReview(raw,expected){
 const m=verify(raw,expected)
 if(m.keyIdMatched!==true||m.offlineModeVerified!==true)throw Error('acceptance-reference-or-mode-unconfirmed')
 return m
}
