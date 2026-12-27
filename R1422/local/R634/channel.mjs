const aligned=new WeakSet()
export function takeOperation(snapshot){
 const op=snapshot.operation
 if(snapshot.mappingAligned===true&&Object.isFrozen(snapshot)&&Object.isFrozen(op)&&op&&typeof op==='object')aligned.add(op)
 return op
}
export function consumeMapping(op){return aligned.delete(op)}
