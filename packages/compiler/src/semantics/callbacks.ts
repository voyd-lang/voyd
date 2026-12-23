import { distinct, same, type Ty, type Types } from "./types.js";

/** An omitted callback row is polymorphic, and never authorizes forgetting
 * effects. Carry the supplied requirements through visible structural fields,
 * results and tuples without changing the requested field set. */
export function retainRows(types:Types,target:Ty,sources:Ty[]):Ty {
  const actual=sources.filter(t=>t.id!=="never");
  if(!actual.length) return target;
  if(target.fn && (!target.fn.row || target.fn.row.open) && actual.every(t=>t.fn)){
    const first=actual[0]!;
    if(actual.every(t=>t===first)) return first;
    const row=distinct(actual.flatMap(t=>t.fn!.row?.types??[]));
    return types.function({...target.fn,row:{types:row,open:false}});
  }
  if(target.kind==="tuple" && actual.every(t=>t.kind==="tuple")){
    const args=target.args.map((t,i)=>retainRows(types,t,actual.map(s=>s.args[i]!)));
    if(args.some((a,i)=>!same(a,target.args[i]!))) return types.tuple(args);
  }
  if(target.kind==="record"){
    let changed=false;
    const fields=target.fields.map(f=>{
      const values=actual.flatMap(t=>t.fields.filter(field=>field.name===f.name).map(field=>field.type));
      const type=retainRows(types,f.type,values);
      if(!same(type,f.type)) changed=true;
      return {...f,type};
    });
    if(changed) return types.record(fields);
  }
  return target;
}
