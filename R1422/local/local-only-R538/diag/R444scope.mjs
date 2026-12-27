export function requireHotelCode(rows,Diagnostic){
 if(!Array.isArray(rows))throw new Diagnostic('scope-invalid')
 if(!rows.length)throw new Diagnostic('scope-missing')
 if(rows.length!==1)throw new Diagnostic('scope-ambiguous')
 const code=rows[0]?.hotel_code
 if(typeof code!=='string'||!code.trim())throw new Diagnostic('scope-hotel-code-invalid')
 if(code!==code.trim())throw new Diagnostic('scope-hotel-code-whitespace')
 return code
}

