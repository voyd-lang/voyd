import type { Expr, Expression } from "../parser/ast.js";
import { fail } from "../source.js";
import type { Body } from "./body.js";
import { invokeMethod } from "./calls.js";
import type { IR } from "./codegen-view/index.js";
import { atPlace, block, runtime, select, type Value } from "./ir.js";
import { optionalPayload } from "./values.js";

export function forLoop(b:Body,e:Expression<"for">):Value {
  const {span}=e;
  const source=b.expr(e.source);
  const iterator=invokeMethod(b,source,{name:"iter",span,args:[]});
  const outer:IR[]=[];
  const cursor=b.store(runtime(span,"cell","$place",[iterator.ir]),outer);
  const items:IR[]=[];
  const next=invokeMethod(b,atPlace(iterator.type,cursor),{name:"next",span,args:[]});
  const type=optionalPayload(next.type);
  if(!type) fail(span,"Iterator.next must produce an Optional");
  const item=b.store(next.ir,items);
  items.push(select(span,"void",runtime(span,"is","bool",[item],{name:"None"}),
    {kind:"break",span,type:"never"},{kind:"literal",span,type:"void",value:null}));
  b.scoped(e.body.span,()=>{
    const value={type,ir:runtime(span,"field",type.id,[item],{name:"value"})};
    items.push(...b.bindPattern(e.pattern,value,false));
    b.loops++;
    items.push(b.expr(e.body,undefined,true).ir);
    b.loops--;
  });
  outer.push({kind:"while",type:"void",span,body:block(items,span),condition:{kind:"literal",span,type:"bool",value:true}});
  return b.void(block(outer,span));
}

export function subscript(b:Body,e:Expression<"index">,write?:Expr):Value {
  const {span}=e;
  const args=[e.index,...(write?[write]:[])].map(value=>({value,span:value.span,mutable:false}));
  return invokeMethod(b,b.expr(e.receiver),{span,name:write?"subscript_set":"subscript_get",args});
}
