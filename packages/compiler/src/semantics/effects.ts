import type { Expr, Expression, Handler } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import { Body } from "./body.js";
import type { Signature } from "./catalog.js";
import { implicitParam } from "./calls.js";
import type { IR } from "./codegen-view/index.js";
import { checkContinuation } from "./continuations.js";
import { scopedResult } from "./exits.js";
import { closure, lift } from "./functions.js";
import { block, get, read, runtime, snapshot, type Value } from "./ir.js";
import { emitCall, operationInfo } from "./targets.js";
import { parameterType, same, type Parameter, type Ty } from "./types.js";

export type Continuation={mode:"resume"|"tail"; handle:IR; argument:Ty; answer:Ty};

export function handle(b:Body,e:Expression<"try"|"with">,expected?:Ty,discard=false):Value {
  const {span}=e;
  const items:IR[]=[],callbacks:IR[]=[],names:string[]=[];
  const installed=e.kind==="with"?b.types.resolve(e.trait,b.scope):undefined;
  const result=discard?undefined:expected;
  const {child,captures}=lift(b,{expr:e.body,span,params:[],result,mode:"scope"});
  child.enclosing=b;
  const value=child.expr(e.body,result,discard);
  child.finish(value);
  const type=child.fn.result!;
  const work=closure(child.fn,b.types.get("$continuation"),captures,span);
  const handled=new Map<Ty,Set<string>>();
  const register=(sig:Signature,callback:IR,at:Span)=>{
    const id=operationInfo(b.world,sig).id;
    const operations=handled.get(sig.trait!)??new Set<string>();
    if(operations.has(id)) fail(at,"Duplicate handler for "+sig.decl.name,"effect");
    operations.add(id);
    handled.set(sig.trait!,operations);
    callbacks.push(callback);
    names.push(id);
  };
  if(e.kind==="with"){
    const trait=installed!;
    if(trait.kind!=="trait") fail(e.trait.span,"with requires a trait capability","effect");
    const receiver=b.expr(e.value,trait);
    b.relations.check(receiver.type,trait,b.scope.module,e.value.span);
    const place=b.store(runtime(e.value.span,"cell","$place",[snapshot(receiver)]),items);
    for(const req of operations(b,trait)) {
      const cb=installOperation(b,{req,receiver:receiver.type,place,span});
      register(req,cb,span);
    }
    if(!handled.has(trait)) handled.set(trait,new Set());
  }else{
    for(const h of e.handlers) {
      const sig=selectOperation(b,h);
      const cb=clause(b,{h,sig,answer:type,loans:child.loans});
      register(sig,cb,h.span);
    }
  }
  const remaining=new Set(child.fn.needs.keys());
  for(const [trait,ids] of handled){
    const missing=operations(b,trait).find(req=>!ids.has(operationInfo(b.world,req).id));
    if(!missing) remaining.delete(trait.id);
    else if(e.kind==="try" && !e.open) fail(span,"Incomplete handler, missing operation "+missing.decl.name,"effect");
  }
  b.require([...remaining].map(id=>b.types.get(id)),span);
  const op=e.kind==="try"?"prompt":"with";
  const exits=child.exits;
  const raw=runtime(span,op,exits.size?"$completion":type.id,[work.ir,...callbacks],
    {names,name:exits.size?"delimited":undefined});
  items.push(scopedResult(b,{raw,type,exits}));
  return {type,ir:block(items,span)};
}

function operations(b:Body,trait:Ty):Signature[]{
  return b.catalog.requirements(trait).filter(c=>c.decl.params[0]?.name==="self").map(c=>b.catalog.signature(c));
}

function installOperation(b:Body,{req,receiver,place,span}:{req:Signature;receiver:Ty;place:IR;span:Span}):IR {
  const methods=b.catalog.methods(receiver,req.decl.name,req.trait)[1]!;
  const method=methods.find(m=>b.catalog.matchesRequirement(m,req));
  if(!method) fail(span,"Missing implementation for "+req.decl.name,"trait");
  const sig=b.catalog.signature(method);
  const params=req.params.slice(1).map(p=>p.decl.mutable?"$place":parameterType(p,b.types).id);
  const fn=b.world.create(span,["$place",...params],req.result);
  const child=new Body(b.world,fn,b.scope);
  const base=get(span,0,"$place");
  const args=[sig.params[0]!.decl.mutable?base:read(base,receiver),...params.map((t,i)=>get(span,i+1,t))];
  child.finish(emitCall(child,sig,args,span));
  b.require([...fn.needs.keys()].map(id=>b.types.get(id)),span);
  return closure(fn,b.types.get("$continuation"),[place],span).ir;
}

function selectOperation(b:Body,h:Handler):Signature {
  const trait=b.types.resolve(h.trait,b.scope);
  const options=operations(b,trait).filter(s=>s.decl.name===h.name);
  if(options.length>1 && h.params.some(p=>!p.type))
    fail(h.span,"Overloaded handler arguments need explicit type annotations","effect");
  const matches=options.filter(s=>s.params.length===h.params.length+1 && h.params.every((p,i)=>
    !p.type || same(b.types.resolve(p.type,b.scope),s.params[i+1]!.type)));
  if(matches.length!==1) fail(h.span,"Expected a unique operation signature for "+h.name,"effect");
  const sig=matches[0]!;
  if((h.mode==="resume")!==sig.decl.resume)
    fail(h.span,"Handler continuation must be "+(sig.decl.resume?"resume":"tail"),"effect");
  return sig;
}

function clause(b:Body,{h,sig,answer,loans}:{h:Handler;sig:Signature;answer:Ty;loans:Set<string>}):IR {
  const {span,mode}=h;
  const result=mode==="tail"?sig.result!:answer;
  const params:Parameter[]=[
    {decl:implicitParam(mode,h.modeSpan??span),type:b.types.get("$continuation")},
    ...h.params.map((decl,i)=>({decl,type:sig.params[i+1]!.type}))
  ];
  const never=(e:Expr)=>e.kind==="call" && e.callee.kind==="name" &&
    b.scope.module.lookup(e.callee.name).some(r=>r.decl.kind==="fn" && r.decl.result?.kind==="name" && r.decl.result.name==="never");
  checkContinuation(h,never);
  const {child,captures,free}=lift(b,{expr:h.body,params,result,span,mode:"handler"});
  for(const name of loans) if(free.has(name)) fail(free.get(name)!,"Handler conflicts with exclusive access to "+name,"access");
  child.continuation={mode,handle:get(span,captures.length,"$continuation"),argument:sig.result!,answer};
  child.finish(child.expr(h.body,result,result.id==="void"));
  b.require([...child.fn.needs.keys()].map(id=>b.types.get(id)),span);
  return closure(child.fn,b.types.get("$continuation"),captures,span).ir;
}

export function continueCall(b:Body,c:Continuation,e:Expression<"call">):Value {
  const {span,args}=e;
  if(args.length!==(c.argument.id==="void"?0:1)) fail(span,"Wrong argument count for "+c.mode,"effect");
  const v=args.length?b.coerce(b.expr(args[0]!.value,c.argument),c.argument,span):undefined;
  if(c.mode==="tail") return v??b.void({kind:"literal",type:"void",span,value:null});
  return {type:c.answer,ir:runtime(span,"resume",c.answer.id,[c.handle,...(v?[v.ir]:[])])};
}
