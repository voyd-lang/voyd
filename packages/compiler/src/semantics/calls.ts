import type { Expression } from "../parser/ast.js";
import { fail } from "../source.js";
import type { Body } from "./body.js";
import { runtime, type Value } from "./ir.js";
import type { Ty } from "./types.js";

export function call(b:Body,e:Expression<"call">,_expected?:Ty):Value {
  const {span,callee}=e;
  if(callee.kind!=="name") fail(span,"Expected function");
  const candidates=b.scope.module.lookup(callee.name,callee.span).flatMap(r=>b.catalog.fromRef(r));
  const targets=candidates.filter(c=>c.decl.params.length===e.args.length);
  if(!targets.length) fail(span,"No matching function "+callee.name,"resolve");
  const sig=b.catalog.signature(targets[0]!);
  const args=e.args.map((a,i)=>{
    const p=sig.params[i]!;
    const v=b.expr(a.value,p.type);
    b.relations.check(v.type,p.type,b.scope.module,a.span);
    if(p.decl.mutable && (!a.mutable || !v.place)) fail(a.span,"Mutable argument requires ~ and writable storage","access");
    return p.decl.mutable?v.place!:v.ir;
  });
  const intrinsic=sig.decl.attrs.find(a=>a.name==="intrinsic");
  if(intrinsic && sig.module.trusted){
    const type=sig.result!;
    return {type,ir:runtime(span,intrinsic.args.id!,type.id,args)};
  }
  const target=b.world.function(sig);
  const type=target.result!;
  return {type,ir:{kind:"call",type:type.id,span,target:target.view.id,args}};
}
