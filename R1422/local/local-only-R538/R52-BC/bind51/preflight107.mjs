const names=['C02存储正式安装结果_20261218.json','C02_101读回与原子结果正式安装_20261218.json','明确未发送取消_隔离待审_20261218/C02明确未发送取消_正式安装结果_20261218.json']
const keys=[['acquire_card_v5','send_intent_v5','persist_trusted_read_v1'],['record_dispatch_result_v6','capture_expected101_v1','record_readback101_v1','close_verified101_v1'],['cancel_explicit_unsent_v1']]
function validate(i,r){
 return keys[i].map(k=>{
  const name='tongxin_'+k
  const values=i===2?[r?.definitions?.[name]]:Array.isArray(r?.procedures)?r.procedures.filter(v=>v?.name===name).map(v=>v.definitionHash):[]
  return values.length===1&&typeof values[0]==='string'&&/^[a-f0-9]{64}$/i.test(values[0])
 })
}
function check(m,db,id){
 const s=m?.scope
 return [m?.installed===true,m?.commitAcknowledged===true,s?.db===db,typeof s?.guid==='string'&&s.guid.toUpperCase()===id,Number(s?.bad)===0, s?.bad===0||s?.bad==='0']
}
export function preflight107(reports,db,id){
 if(!db||!id||!Array.isArray(reports)||reports.length!==3)throw Error('manifest-context')
 for(let i=0;i<3;i++){
  if(!validate(i,reports[i]).every(Boolean))throw Error('manifest-definition-'+i)
  if(i&&!check(reports[i],db,id).every(Boolean))throw Error('manifest-scope-'+i)
 }
 return true
}
export function inject107(src){
 const first=src.indexOf(' const report=JSON.parse(')
 const last=src.indexOf(' const reconciliationHash=',first)
 const before=src.indexOf(' await pool.connect();')
 if(!(before>0&&first>before&&last>first)||src.includes('preflight107'))throw Error('startup-anchor')
 const region=src.slice(first,last)
 if(!names.every(n=>region.includes(n)))throw Error('report-path')
 const db=region.match(/manifest\.scope\?\.db!=='([^']+)'/)?.[1]
 const id=region.match(/manifest\.scope\?\.guid\?\.toUpperCase\(\)!=='([^']+)'/)?.[1]
 if(!db||!id)throw Error('scope-anchor')
 return "import {preflight107} from './R52-BC/bind51/preflight107.mjs';\n"+src.slice(0,before)+region+
 ' preflight107([report,reconciliationReport,cancellationReport],'+JSON.stringify(db)+','+JSON.stringify(id)+');\n'+src.slice(before,first)+src.slice(last)
}
