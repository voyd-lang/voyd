import {continueCall} from "./effects.js";
import type { Arg, Expression, FnDecl, Param } from "../parser/ast.js";
import { CompileError, fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import type { Candidate, Signature } from "./catalog.js";
import type { IR } from "./codegen-view/index.js";
import { block, read, runtime, snapshot, type Value } from "./ir.js";
import { byName, hasParam, memberType, same, type Parameter, type Ty } from "./types.js";
import { construct, constructionType, none, optionalAccess, project, wrapOptional } from "./values.js";
import { infer, substitute } from "./relations.js";
import { emitCall } from "./targets.js";

export type Input=Arg & { checked?:Value; implicit?:boolean };
type Request={name:string;args:Input[];span:Span;expected?:Ty;typeArgs?:Ty[];decl?:FnDecl;nameSpan?:Span};
type Match={sig:Signature; values:Value[]; binding:number[][]; score:number; slots:Map<string,Ty>};

export function call(b:Body,e:Expression<"call">,expected?:Ty):Value {
  const {span,callee,args}=e;
  if(callee.kind==="name" && b.continuation?.mode===callee.name) return continueCall(b,b.continuation,e);
  if(callee.kind==="member"){
    const typeArgs=callee.args.map(t=>b.types.resolve(t,b.scope));
    const trait=callee.trait && b.types.resolve(callee.trait,b.scope);
    const method=(receiver:Value)=>invokeMethod(b,receiver,{name:callee.name,args,span,expected,typeArgs,trait,nameSpan:callee.nameSpan??callee.span});
    return callee.optional?optionalAccess(b,callee.receiver,method):method(b.expr(callee.receiver));
  }
  if(callee.kind!=="name" || b.locals.has(callee.name) || b.scope.module.lookup(callee.name,callee.span).some(r=>r.decl.kind==="const")) return invokeClosure(b,b.expr(callee),e);
  const {name}=callee;
  if(name.startsWith("__")) fail(callee.span,"Raw intrinsic names are reserved for the compiler","access");
  const typeArgs=callee.args.map(t=>b.types.resolve(t,b.scope));
  const req:Request={name,args,span,expected,typeArgs,nameSpan:callee.nameSpan??callee.span};
  const module=b.scope.module;
  const ref=byName(module,name);
  if(ref){
    const type=constructionType(b,{kind:"name",name,args:callee.args,span:callee.span},expected);
    const groups=b.catalog.methods(type,"init").map(g=>g.filter(c=>!instance(c)));
    if(groups.some(g=>g.length)) return {...choose(b,{...req,typeArgs:[]},groups),fresh:true};
    if(type.kind!=="object") fail(span,"No accessible constructor for "+name,"access");
    if(args.some(a=>!a.label || a.mutable)) fail(span,"Field construction requires labeled value arguments");
    return construct(b,{kind:"record",type:{kind:"name",name,args:callee.args,span:callee.span},
      fields:args.map(a=>({name:a.label,value:a.value,span:a.span})),span},expected);
  }
  const qualified=qualifier(b,callee);
  if(qualified){
    const {owner,method}=qualified;
    const groups=owner.kind==="trait" ?
      [b.catalog.requirements(owner).filter(c=>instance(c) && c.decl.name===method).map(c=>({...c,operation:true}))]:
      b.catalog.methods(owner,method).map(g=>g.filter(c=>!instance(c)));
    return choose(b,req,groups);
  }
  return invokeNamed(b,req);
}

export function qualifier(b:Body,node:Expression<"name">):{owner:Ty;method:string}|undefined {
  const at=node.name.lastIndexOf("::");
  if(at<0) return;
  const name=node.name.slice(0,at),method=node.name.slice(at+2);
  const ref=byName(b.scope.module,name);
  let owner=b.scope.env.get(name);
  if(!owner && ref && "generics" in ref.decl){
    const generic=node.ownerArgs?.map(t=>b.types.resolve(t,b.scope))??
      [...b.types.variables(ref.decl.generics,ref.module).values()];
    owner=b.types.instantiate(ref,generic,node.span);
  }
  return owner && {owner,method};
}

const instance=(c:Candidate)=>c.decl.params[0]?.name==="self";
export function input(v:Value,implicit=false):Input {
  const span=v.ir.span;
  return {checked:v,implicit,mutable:false,span,value:{kind:"void",span}};
}
export function invokeMethod(b:Body,receiver:Value,req:Request & {trait?:Ty}):Value {
  const groups=b.catalog.methods(receiver.type,req.name,req.trait).map(g=>g.filter(instance));
  if(!req.trait) groups.push(b.scope.module.lookup(req.name).flatMap(r=>b.catalog.fromRef(r)).filter(c=>!c.operation));
  return choose(b,{...req,args:[input(receiver,true),...req.args]},groups);
}
export function invokeNamed(b:Body,req:Request):Value {
  const refs=b.scope.module.lookup(req.name,req.nameSpan);
  const group=refs.filter(r=>!req.decl || req.decl===r.decl).flatMap(r=>b.catalog.fromRef(r));
  return choose(b,req,[group]);
}

function choose(b:Body,req:Request,groups:Candidate[][]):Value {
  const {span,name,args}=req;
  const labels=args.flatMap(a=>a.label?[a.label]:[]);
  if(new Set(labels).size!==labels.length) fail(span,"Duplicate argument label","overload");
  let error:CompileError|undefined;
  for(const group of groups){
    const applicable:Match[]=[];
    for(const c of group){
      const {generics}=c.decl;
      if(req.typeArgs?.length && req.typeArgs.length!==generics.length) continue;
      const env=b.types.variables(generics,c.module,c.env);
      req.typeArgs?.forEach((t,i)=>env.set(generics[i]!.name,t));
      const sig=b.catalog.signature({...c,env});
      if(sig.operation) sig.params=sig.params.slice(1);
      const binding=bindArgs(sig.params,args);
      if(!binding) continue;
      try {
        applicable.push(match(b,req,sig,binding));
      } catch(err){
        if(!(err instanceof CompileError)) throw err;
        error??=err;
      }
    }
    if(!applicable.length) continue;
    applicable.sort((a,c)=>c.score-a.score);
    if(applicable[0]!.score===applicable[1]?.score) fail(span,"Ambiguous overload for "+name,"overload");
    const selected=applicable[0]!;
    return apply(b,req,selected);
  }
  if(error) throw error;
  if(!groups.some(g=>g.length)) fail(span,"Unknown function or method "+name,"resolve");
  fail(span,"No overload of "+name+" accepts these argument labels, arity or type arguments","overload");
}

/** Map each written argument to the positions it supplies. A grouped argument
 * is evaluated once even when it provides multiple (reordered) labels. */
function bindArgs(params:Parameter[],args:Input[]):number[][]|undefined {
  const used=new Set<number>();
  const result:number[][]=[];
  for(const arg of args){
    const position=params.findIndex((p,i)=>!used.has(i) && p.decl.label===arg.label);
    const positions=position>=0?[position]:(!arg.label && !arg.implicit?
      params.flatMap((p,i)=>p.decl.label && !used.has(i)?[i]:[]):[]);
    if(!positions.length) return;
    for(const i of positions) used.add(i);
    result.push(positions);
  }
  if(params.some((p,i)=>!used.has(i)&&!p.decl.optional&&!p.decl.default)) return;
  return result;
}

const grouped=(a:Input,p:Parameter)=>!a.label && !!p.decl.label;
function match(b:Body,req:Request,sig:Signature,binding:number[][]):Match {
  const slots=new Map<string,Ty>();
  let score=0;
  const values=req.args.map((a,index)=>{
    const p=sig.params[binding[index]![0]!]!;
    const t=substitute(b.types,p.type,slots);
    const hint=grouped(a,p) || t.kind==="param" ? undefined : t;
    const v=a.checked??b.expr(a.value,hint);
    const literal=a.value.kind==="unary" && ["-","+"].includes(a.value.op)?a.value.value:a.value;
    if(literal.kind==="number" && !/[if](32|64)$/.test(literal.raw)) {
      const preferred=!/^0x/i.test(literal.raw) && /[.eE]/.test(literal.raw)?"f64":"i32";
      if(t.id===preferred) score+=1;
    }
    if(grouped(a,p) && !["record","object","intersection"].includes(v.type.kind))
      fail(a.span,"A group of labeled arguments requires a record or object","overload");
    for(const pos of binding[index]!) {
      const param=sig.params[pos]!;
      const field=grouped(a,param) && v.type.fields.find(f=>f.name===param.decl.label);
      if(grouped(a,param) && !field){
        if(param.decl.default || param.decl.optional) continue;
        fail(a.span,"Missing argument label "+param.decl.label,"overload");
      }
      const source=field?memberType(field,b.types):v.type;
      const pattern=param.type;
      infer(pattern,source,slots);
      const want=substitute(b.types,pattern,slots);
      const ok=b.relations.fits(source,want,b.scope.module) ||
        param.decl.optional && b.relations.fits(source,b.types.optional(want),b.scope.module);
      if(!ok && !hasParam(want)){
        if(param.decl.mutable) fail(a.span,"Writable storage must match exactly. Expected "+want.id+" but found "+source.id,"access");
        if(want.fn && source.fn && want.fn.row && !want.fn.row.open)
          fail(a.span,"Callback type or effect row exceeds the bound of "+req.name,"effect");
        b.relations.check(source,want,b.scope.module,a.span);
      }
      if(!hasParam(pattern)) score+=same(source,want)?6:3;
      else if(pattern.kind!=="param") score+=2;
      if(a.value.kind==="lambda" && want.fn && a.value.params.length===want.fn.params.length) score+=1;
    }
    return v;
  });
  // Prefer a concrete receiver implementation over a generic extension.
  if(sig.receiver) score-=sig.env.size-sig.decl.generics.length;
  return {sig,values,binding,score,slots};
}

function apply(b:Body,req:Request,m:Match):Value {
  const {span,args}=req;
  const {sig,slots,values,binding}=m;
  const {decl}=sig;
  if(sig.trait?.origin && sig.trait.origin.module!==b.scope.module && !sig.trait.origin.decl.pub)
    fail(span,"Trait "+sig.trait.name+" is private to "+sig.trait.origin.module.name,"access");
  if(sig.receiver && !sig.trait && sig.module!==b.scope.module && !decl.pub)
    fail(span,"Method "+decl.name+" is private to "+sig.module.name,"access");
  if(sig.result && req.expected) infer(sig.result,req.expected,slots);
  const sub=(type:Ty)=>substitute(b.types,type,slots);
  const env=new Map([...sig.env].map(([name,type])=>[name,sub(type)]));
  for(const [name,t] of sig.env){
    const value=env.get(name)!;
    if(t.kind==="param" && value===t && ![...b.scope.env.values()].includes(t))
      fail(span,"Cannot infer type argument "+name+" of "+decl.name);
    if(t.bound && !b.relations.fits(value,sub(t.bound),b.scope.module))
      fail(span,"Type "+value.id+" does not satisfy "+sub(t.bound).id,"trait");
  }
  const chosen=b.catalog.signature({...sig,env,receiver:sig.receiver&&sub(sig.receiver),trait:sig.trait&&sub(sig.trait)});
  if(chosen.operation) chosen.params=chosen.params.slice(1);
  const {params}=chosen;
  const prepare:IR[]=[], ordered:IR[]=[], paths:string[]=[];
  const reference=req.nameSpan??span;
  b.world.analysis.references.push({span:reference,definition:decl.nameSpan??decl.span});
  const simple=binding.every((p,i)=>p.length===1 && p[0]===i && !grouped(args[i]!,params[i]!)) &&
    binding.length===params.length && !chosen.chain;
  for(const [i,arg] of args.entries()){
    const v=values[i]!;
    const positions=binding[i]!;
    const group=grouped(arg,params[positions[0]!]!);
    const groupValue=group?{type:v.type,ir:b.store(v.ir,prepare)}:v;
    for(const pos of positions){
      const p=params[pos]!;
      if(group && !v.type.fields.some(f=>f.name===p.decl.label)) continue;
      const supplied=group?project(b,groupValue,p.decl.label!,arg.span):v;
      const borrowHazard=params.some(other=>other.decl.mutable) || args.slice(i+1).some(other=>
        !["name","number","bool","void"].includes(other.value.kind));
      const ir=argument(b,{p,arg,v:supplied,paths,group,span,borrowHazard});
      ordered[pos]=simple?ir:b.store(ir,prepare);
      if(p.type.fn && supplied.type.fn) p.type=supplied.type;
    }
  }
  defaults(b,chosen,ordered,prepare);
  const value=emitCall(b,chosen,ordered,span);
  if(chosen.chain){
    const type=chosen.receiver!;
    const place=block([...prepare,value.ir,ordered[0]!],span,"$place");
    return {type,ir:read(place,type),place,path:values[0]?.path,fresh:values[0]?.fresh};
  }
  return prepare.length?{...value,ir:block([...prepare,value.ir],span)}:value;
}

function argument(b:Body,{p,arg,v,paths,group,span,borrowHazard=true}:{borrowHazard?:boolean;p:Parameter;arg:Input;v:Value;paths:string[];group:boolean;span:Span}):IR {
  const {decl,type}=p;
  if(decl.mutable){
    if(group || !(arg.implicit || arg.mutable)) fail(span,"Mutable argument "+decl.name+" requires an explicit ~ marker","access");
    if(!same(v.type,type)) fail(span,"Mutable storage must match exactly: "+type.id+" required, found "+v.type.id,"access");
    if(v.path){
      const path=v.path;
      if(paths.some(x=>x===path || x.startsWith(path+".") || path.startsWith(x+"."))) fail(span,"Exclusive arguments overlap at "+path,"access");
      paths.push(path); b.loans.add(path.split(".")[0]!);
    }
    if(v.place) return v.place;
    if(arg.implicit && v.fresh) return runtime(span,"cell","$place",[v.ir]);
    fail(span,"Mutable argument requires writable storage, found immutable value","access");
  }
  if(arg.mutable) fail(span,"Unexpected mutable argument marker ~","access");
  const actual=decl.optional?wrapOptional(b,v,type,arg.span):b.coerce(v,type,arg.span);
  // Ordinary parameters are non-writable. A callee that stores a value
  // snapshots it at that boundary. Stage an explicit snapshot on observable
  // aliasing during argument evaluation.
  return borrowHazard?snapshot(actual):actual.ir;
}

function defaults(b:Body,sig:Signature,ordered:IR[],items:IR[]) {
  if(ordered.length===sig.params.length && sig.params.every((_,i)=>ordered[i])) return;
  const original=b.scope,locals=b.locals;
  b.scope=sig;
  b.locals=new Map();
  try {
    sig.params.forEach(({decl:p,type},i)=>{
      if(!ordered[i]){
        if(p.default) ordered[i]=b.store(b.coerce(b.expr(p.default,type),type,p.default.span).ir,items);
        else if(p.optional) ordered[i]=none(b,p.span).ir;
        else fail(p.span,"Missing required argument "+p.name);
      }
      const ir=p.mutable?read(ordered[i]!,type):ordered[i]!;
      b.locals.set(p.name,{span:p.nameSpan??p.span,value:{type:p.optional?b.types.optional(type):type,ir}});
    });
  }finally{b.scope=original;b.locals=locals;}
}

function invokeClosure(b:Body,closure:Value,e:Expression<"call">):Value {
  const {span,args}=e;
  const fn=closure.type.fn;
  if(!fn) fail(span,"Cannot call value of type "+closure.type.id);
  const binding=bindArgs(fn.params,args);
  if(!binding) fail(span,"Invalid callback argument count or labels","overload");
  const prepare:IR[]=[],ordered:IR[]=[],paths:string[]=[];
  const target=b.store(closure.ir,prepare);
  args.forEach((arg,i)=>{
    const pos=binding[i]![0]!,p=fn.params[pos]!;
    const v=b.expr(arg.value,p.type);
    ordered[pos]=b.store(argument(b,{p,arg,v,paths,group:false,span}),prepare);
  });
  fn.params.forEach(({decl},i)=>{if(!ordered[i] && decl.optional) ordered[i]=none(b,span).ir;});
  b.require(fn.row?.types??[],span);
  const result=runtime(span,"invoke",fn.result.id,[target,...ordered]);
  return {type:fn.result,ir:block([...prepare,result],span)};
}

export const implicitParam=(name:string,span:Span,mutable=false):Param=>({name,span,mutable,optional:false});
