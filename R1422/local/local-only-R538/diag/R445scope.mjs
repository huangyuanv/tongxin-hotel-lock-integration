import {requireHotelCode} from './R444scope.mjs'
const schemaSql="SELECT TYPE_NAME(system_type_id) AS kind FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.hotel') AND name=N'hotel_code'"
export async function readHotelScope(pool,readScope,Diagnostic){
 let metadata
 try{metadata=(await pool.request().query(schemaSql)).recordset}
 catch{throw new Diagnostic('scope-schema-query-failed')}
 if(!Array.isArray(metadata)||metadata.length!==1)throw new Diagnostic('scope-schema-unconfirmed')
 if(!['nvarchar','varchar','nchar','char'].includes(metadata[0]?.kind))throw new Diagnostic('scope-schema-type')
 return requireHotelCode(await readScope(),Diagnostic)
}
