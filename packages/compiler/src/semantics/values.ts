import type { Expr, Expression, TypeNode } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import { block, runtime, select, snapshot, type Value } from "./ir.js";
import { byName, fieldVisible, hasParam, memberType, options, same, type Member, type Ty } from "./types.js";
import type { IR } from "./codegen-view/index.js";
import {segment} from "./access.js";
import { lexicalExit } from "./exits.js";
import { infer } from "./relations.js";

export function construct(b:Body,e:Expression<"record">,expected?:Ty):Value {
  const {span}=e;
  let target=e.type ? constructionType(b,e.type,expected):undefined;
  if(target && target.kind!=="object") fail(span,"Only nominal object fields may be constructed directly","access");
  const fields=new Map<string,Member>();
  const args:IR[]=[],names:string[]=[];
  const context=target??(expected?.kind==="record"?expected:undefined);
  const slots=new Map<string,Ty>();
  for(const f of e.fields) {
    const {name}=f;
    names.push(name??"");
    if(name===undefined) {
      const spread=b.expr(f.value);
      if(!["record","object"].includes(spread.type.kind)) fail(f.span,"Spread requires object fields");
      for(const field of spread.type.fields) {
        if(!fieldVisible(field,b.scope.module)) fail(f.span,"Private field "+field.name+" cannot be spread","access");
        fields.set(field.name,{name:field.name,optional:field.optional,type:field.type});
      }
      args.push(snapshot(spread)); continue;
    }
    if(fields.has(name) && e.fields.filter(f=>f.name===name).length>1) fail(f.span,"Duplicate field "+name);
    const field=context?.fields.find(x=>x.name===name);
    if(target && !field) fail(f.span,"Unknown field "+name+" on "+target.id);
    if(field && !fieldVisible(field,b.scope.module)) fail(f.span,"Private field "+name+" is not visible","access");
    let v=b.expr(f.value,field?.type);
    if(field){
      if(b.unresolved(field.type)) infer(field.type,field.optional?optionalPayload(v.type)??v.type:v.type,slots);
      else v=field.optional?wrapOptional(b,v,field.type,f.span):b.coerce(v,field.type,f.span);
    }
    args.push(snapshot(v));
    fields.set(name,{name,type:field?.optional?field.type:v.type,optional:field?.optional??false});
  }
  if(target && hasParam(target) && target.origin) {
    const actual=target.args.map(t=>slots.get(t.id)??t);
    if(actual.some(t=>t.kind==="param" && ![...b.scope.env.values()].includes(t)))
      fail(span,"Cannot infer type arguments for "+target.name);
    target=b.types.instantiate(target.origin,actual,span);
  }
  if(target || context){
    for(const f of (target??context)!.fields) {
      const found=fields.get(f.name);
      if(!found) {
        if(!f.optional) fail(span,"Missing required field "+f.name);
        const absent=none(b,span);
        args.push(absent.ir);names.push(f.name);
        fields.set(f.name,{name:f.name,type:f.type,optional:true});
      } else {
        if(!fieldVisible(f,b.scope.module)) fail(span,"Cannot initialize private field "+f.name,"access");
        if(!b.unresolved(f.type)) b.relations.check(found.type,f.type,b.scope.module,span);
      }
    }
  }
  const type=target??b.types.record([...fields.values()]);
  return {type,ir:runtime(span,"record",type.id,args,{names}),fresh:true};
}

export function constructionType(b:Body,node:TypeNode,expected?:Ty):Ty {
  if(node.kind!=="name") fail(node.span,"Expected nominal type");
  const ref=byName(b.scope.module,node.name,node.span);
  if(!ref || !("generics" in ref.decl)) fail(node.span,"Unknown object "+node.name,"resolve");
  if(!node.args.length && ref.decl.generics.length) {
    const hinted=expected && options(expected).filter(t=>t.origin?.id===ref.id);
    if(hinted?.length===1) return hinted[0]!;
    const env=b.types.variables(ref.decl.generics,ref.module);
    return b.types.instantiate(ref,[...env.values()],node.span);
  }
  const t=b.types.resolve(node,b.scope);
  return t;
}

export function project(b:Body,v:Value,name:string,span:Span):Value {
  const type=v.type.bound??v.type;
  const field=type.fields.find(f=>f.name===name);
  if(!field) fail(span,"No field "+name+" on "+type.id);
  if(!fieldVisible(field,b.scope.module)) fail(span,"Field "+name+" is private","access");
  if(field.decl){
    const end=span.end;
    b.world.analysis.references.push({span:{...span,start:end-name.length},definition:field.decl.nameSpan??field.decl.span});
  }
  const result=memberType(field,b.types);
  const place=v.place && runtime(span,"lens","$place",[v.place],{name});
  return {type:result,ir:runtime(span,"field",result.id,[v.ir],{name}),place,path:v.path && v.path+"."+segment(name)};
}

export function collection(b:Body,e:Expression<"tuple"|"array"|"range">,expected?:Ty):Value {
  const {span}=e;
  if(e.kind==="range"){
    const bound=expected?.origin?.id==="Range"?expected.args[0]:undefined;
    const start=e.start && b.expr(e.start,bound);
    const end=e.end && b.expr(e.end,bound??start?.type);
    const element=start?.type??end?.type??bound??b.types.get("i32");
    if(start && end) b.relations.check(end.type,start.type,b.scope.module,span);
    if(!["i32","i64","f32","f64"].includes(element.id)) fail(span,"Range requires numeric bounds");
    const type=b.types.standard("Range",[element]);
    const missing:IR={kind:"literal",type:"$missing",value:null,span};
    return {type,ir:runtime(span,"range",type.id,[start?.ir??missing,end?.ir??missing],{name:e.inclusive?"inclusive":"exclusive"}),fresh:true};
  }
  const array=e.kind==="array";
  const hints=expected?.origin?.id==="Array" || expected?.kind==="tuple"?expected.args:[];
  const values=e.items.map((node,i)=>{
    const hint=hints[array?0:i];
    const value=b.expr(node,hint);
    return hint && !b.unresolved(hint)?b.coerce(value,hint,node.span):value;
  });
  const element=hints[0] && !b.unresolved(hints[0]) ? hints[0] : undefined;
  if(array && !element && !values.length) fail(span,"Cannot infer the element type of an empty array");
  const type=array?
    b.types.standard("Array",[element??b.relations.join(values.map(v=>v.type),b.scope.module,span)]):
    b.types.tuple(values.map(v=>v.type));
  return {type,ir:runtime(span,e.kind,type.id,values.map(snapshot)),fresh:true};
}

export const optionalPayload=(t:Ty):Ty|undefined=>{
  const choices=options(t);
  return choices.length===2 && choices.some(x=>x.id==="None") ? choices.find(x=>x.origin?.id==="Some")?.args[0]:undefined;
};
export const none=(b:Body,span:Span):Value=>({
  type:b.types.standard("None"),ir:runtime(span,"record","None",[],{names:[]}),fresh:true
});
export function wrapOptional(b:Body,v:Value,type:Ty,span:Span):Value {
  const opt=b.types.optional(type);
  if(b.relations.fits(v.type,opt,b.scope.module)) return {...v,type:opt};
  const value=b.coerce(v,type,span);
  const present=b.types.standard("Some",[type]);
  return {type:opt,ir:runtime(span,"record",present.id,[snapshot(value)],{names:["value"]}),fresh:true};
}

export function optionalAccess(b:Body,receiver:Expr,run:(v:Value)=>Value):Value {
  const source=b.expr(receiver);
  const type=optionalPayload(source.type);
  if(!type) fail(receiver.span,"Optional chaining requires an Optional");
  const {span}=receiver;
  const items:IR[]=[];
  const value=b.store(source.ir,items);
  const result=run({type,ir:runtime(span,"field",type.id,[value],{name:"value"})});
  const wrapped=optionalPayload(result.type)?result:wrapOptional(b,result,result.type,span);
  items.push(select(span,wrapped.type.id,runtime(span,"is","bool",[value],{name:"None"}),none(b,span).ir,wrapped.ir));
  return {type:wrapped.type,ir:block(items,span)};
}

export function unwrap(b:Body,e:Expression<"binary"|"propagate">):Value {
  const {span}=e;
  const fallback=e.kind==="binary";
  const source=b.expr(fallback?e.left:e.value);
  const payload=optionalPayload(source.type);
  const success=options(source.type).find(t=>t.origin?.id==="Ok");
  const error=options(source.type).find(t=>t.origin?.id==="Err");
  const type=payload??success?.args[0];
  if(!type || (!payload && (!error || fallback))) fail(span,"Expected an Optional"+(fallback?" for ??":" or Result to propagate"));
  const items:IR[]=[];
  const value=b.store(source.ir,items);
  const found=runtime(span,"field",type.id,[value],{name:"value"});
  let missing:IR;
  if(fallback) missing=b.coerce(b.expr(e.right,type),type,e.right.span).ir;
  else{
    const result=b.owner.fn.result;
    if(!result) fail(span,"Propagation requires an explicit return type");
    const failure=options(result).find(t=>payload?t.id==="None":t.origin?.id==="Err");
    if(!failure || (payload?!optionalPayload(result):!options(result).some(t=>t.origin?.id==="Ok")))
      fail(span,"Propagation requires a compatible "+(payload?"Optional":"Result")+" return type");
    let ret=value;
    if(!payload && error && !same(error,failure)){
      b.relations.check(error.args[0]!,failure.args[0]!,b.scope.module,span);
      const data=runtime(span,"field",error.args[0]!.id,[value],{name:"error"});
      ret=runtime(span,"record",failure.id,[data],{names:["error"]});
    }
    missing=lexicalExit(b,"return",span,{type:result,ir:ret});
  }
  const test=runtime(span,"is","bool",[value],{name:payload?"None":error!.id});
  items.push(select(span,type.id,test,missing,found));
  return {type,ir:block(items,span)};
}
