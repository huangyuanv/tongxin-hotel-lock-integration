export function verifyIdentity(row,db,guid,Diagnostic){
 if(!row||row.db!==db||typeof row.guid!=='string'||row.guid.toUpperCase()!==guid||
    (row.bad!==0&&row.bad!=='0'))throw new Diagnostic('lab-identity-rejected')
}
