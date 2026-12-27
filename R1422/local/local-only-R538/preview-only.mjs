import {queryOnly} from './query-only.mjs'
export function previewOnly(hotelId,handler){
 const fallback=queryOnly(hotelId,handler)
 const path='/api/hotels/'+hotelId+'/room-card/evidence-preview'
 return function(req,res,...args){
  if(req.method==='POST'&&req.url===path)return handler.call(this,req,res,...args)
  return fallback.call(this,req,res,...args)
 }
}

