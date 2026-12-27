const categories=new Map([['EDRIVER','driver'],['ETIMEOUT','timeout'],['ESOCKET','transport'],['ELOGIN','login'],[4060,'database-open'],[18456,'login']])
export function connectCode(error){
 const code=error?.code
 const key=typeof code==='string'&&/^(4060|18456)$/.test(code)?Number(code):code
 return 'lab-connect-'+(categories.get(key)??'failed')
}
