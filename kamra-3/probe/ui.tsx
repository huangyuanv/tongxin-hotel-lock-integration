import {useState} from 'react'
// The three tested components are bundled as source. Other dependencies are isolated.
const blank = () => null
export default blank
export {
  blank as BedDouble, blank as Check, blank as CircleCheck, blank as KeyRound,
  blank as Loader2, blank as MessageCircle, blank as Printer, blank as Star, blank as Wifi,
  blank as ArrowLeft, blank as Minus, blank as TriangleAlert, blank as CalendarDays,
  blank as CreditCard, blank as Fingerprint, blank as FileText, blank as LogIn, blank as LogOut,
  blank as ShieldCheck, blank as User, blank as UserX, blank as IdDocumentField, blank as SignaturePad,
  blank as useUILanguage, blank as useRealtime, blank as stayRatesVersion,
}
function unexpected() {
  const error = new Error('Unexpected service or navigation')
  window.__unexpected.push(error.message)
  throw error
}
export {
  unexpected as acceptBookingRequest, unexpected as amendStayConfirmed, unexpected as confirmHold,
  unexpected as declineBookingRequest, unexpected as idDocumentImage, unexpected as promoteWaitlist,
  unexpected as changeWaitlistRoomType, unexpected as setLateArrival, unexpected as verifyPrecheckin,
  unexpected as listResource, unexpected as updateResource, unexpected as amendStayPreview,
}
export const useNavigate = () => unexpected
export const useAuth = () => ({allowed:()=>false})
export const t = (s: string, vars={}) => s?.replace(/\{(\w+)\}/g, (_,k) => String(vars[k] ?? '{'+k+'}'))
export const tn = (n, one, many, vars={}) => t(n===1?one:many,{n,...vars})
export const useT = () => ({t,tn})
export const cn = (...ns) => ns.filter(Boolean).join(' ')
export const fmtAmount = String, fmtMoney = String, cur=()=>'', moneyEps=()=>0.005
export const sellsAlcohol=()=>false, normalizeNationality=String, isMaskedContact=()=>false
export const toFullPath = () => '#'
export const serverError = e => e?.message || 'Test service not available'
export function Link({children}) {return <span>{children}</span>}
export function Badge({children}) {return <span>{children}</span>}
export function Button({children,disabled,onClick,className,type='button'}) {
  return <button type={type} disabled={disabled} className={className} onClick={onClick}>{children}</button>
}
export function Sheet({children,footer,title,description}) {
  return <section id="wizard"><h2>{title}</h2><p>{description}</p>{children}<footer>{footer}</footer></section>
}
export const reservationDetail = (name: string) => window.__service('kamra.api.reservation_detail',{reservation:name})
export const call = (method,args) => window.__service(method,args)

export const getCurrentProperty=()=>'SYN-P'
export const useOutletContext=()=>({refreshKey:1})
export function useSearchParams(){return useState(()=>new URLSearchParams())}
export {unexpected as setHousekeepingStatus,blank as HkMediaView,blank as GuestRequests,blank as StayBilling}

export {unexpected as setCurrentProperty}
