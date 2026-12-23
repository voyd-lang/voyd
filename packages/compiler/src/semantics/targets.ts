import type { Operation } from "@voyd-lang/lib/abi.js";
import { fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import type { Signature } from "./catalog.js";
import type { World } from "./check.js";
import type { IR } from "./codegen-view/index.js";
import { checkData } from "./data.js";
import { runtime, type Value } from "./ir.js";
import { parameterType, type Ty } from "./types.js";

export function emitCall(b:Body,sig:Signature,args:IR[],span:Span):Value {
  const {decl,trait}=sig;
  if(sig.operation){
    const type=sig.result!;
    b.require([trait!],span);
    const operation=operationInfo(b.world,sig);
    return {type,ir:runtime(span,"perform",type.id,args,{operation})};
  }
  if(sig.dynamic) {
    const type=sig.result!;
    b.require(sig.row?.types??[],span);
    const targets:Record<string,string>=Object.create(null);
    b.world.dynamic.push({sig,targets});
    const name=decl.params[0]?.mutable?"mutable":"value";
    return {type,ir:runtime(span,"dispatch",type.id,args,{name,targets})};
  }
  const intrinsic=decl.attrs.find(a=>a.name==="intrinsic");
  if(intrinsic && sig.module.trusted){
    b.require(sig.row?.types??[],span);
    return primitive(b,sig,args,span,intrinsic.args.id!);
  }
  const f=b.world.function(sig);
  const type=f.result!;
  const effects=sig.row && !sig.row.open ? sig.row.types : [...f.needs.keys()].map(x=>b.types.get(x));
  b.require(effects,span);
  return {type,ir:{kind:"call",type:type.id,span,target:f.view.id,args}};
}

function primitive(b:Body,sig:Signature,args:IR[],span:Span,op:string):Value {
  const type=sig.result!;
  const generics=[...sig.env.values()];
  const types=generics.map(t=>t.id);
  if(generics[0]) checkData(b.world,generics[0],op,span);
  if(["i32","i64","f32","f64","sqrt","abs","ceil","floor","trunc","nearest"].includes(op))
    return {type,ir:{kind:"unary",op,type:type.id,span,value:args[0]!}};
  if(op.startsWith("wrapping_")){
    const symbol:Record<string,string>={wrapping_add:"+%",wrapping_sub:"-%",wrapping_mul:"*%"};
    return {type,ir:{kind:"binary",op:symbol[op]!,type:type.id,span,left:args[0]!,right:args[1]!}};
  }
  if(op==="task_spawn" || op==="task_detach") b.require(sig.params[0]?.type.fn?.row?.types??[],span);
  const name=op==="string_slice"?sig.params[1]?.decl.label:undefined;
  return {type,ir:runtime(span,op,type.id,args,{types,name}),fresh:op.endsWith("_new")};
}

export const effectId=(trait:Ty):string=>
  trait.origin?.decl.attrs.find(a=>a.name==="effect")?.args.id??trait.id;
export function operationInfo(world:World,sig:Signature):Operation {
  const trait=sig.trait!;
  const params=sig.params.filter(p=>p.decl.name!=="self").map(p=>parameterType(p,world.types).id);
  const label=trait.id+"::"+sig.decl.name;
  const effect=effectId(trait);
  const identity=sig.decl.attrs.find(a=>a.name==="operation")?.args.id;
  const id=identity??effect+"::"+sig.decl.name+"("+params.join(",")+")";
  if(!sig.result) fail(sig.decl.span,"Trait operation needs a result type","trait");
  return {id,label,effect,params,result:sig.result.id,mutable:sig.decl.params[0]?.mutable,
    mode:sig.decl.resume?"resume":"tail"};
}

export function foreign(b:Body,sig:Signature,id:string,args:IR[]):Value {
  if(!sig.result) fail(sig.decl.span,"External functions require an explicit result");
  const {name,span}=sig.decl;
  const effects=(sig.row?.types??[]).map(effectId);
  const params=sig.params.map(p=>parameterType(p,b.types).id);
  const label=id+"::"+name;
  const operation:Operation={external:id,id:label,label,params,effect:effects[0]??"",effects,mode:"tail",result:sig.result.id};
  b.require(sig.row?.types??[],span);
  return {type:sig.result,ir:runtime(span,"external",sig.result.id,args,{operation,name})};
}
