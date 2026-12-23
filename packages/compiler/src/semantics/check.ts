import { checkConstants,checkConstantDependencies } from "./constants.js";
import { validateTemplates } from "./templates.js";
import { validateDeclarations } from "./declarations.js";
import { linkData, linkShapes } from "./data.js";
import { foreign,emitCall } from "./targets.js";
import type { TypeInfo } from "@voyd-lang/lib/abi.js";
import type { Analysis, CompileOptions, Span } from "../api.js";
import type { FnDecl } from "../parser/ast.js";
import { fail } from "../source.js";
import { Catalog, type Signature } from "./catalog.js";
import type { FunctionView, ProgramCodegenView } from "./codegen-view/index.js";
import type { Program } from "./modules.js";
import { display,hasParam,layoutKey,Types, type Ty } from "./types.js";
import { Body } from "./body.js";
import { get,unit } from "./ir.js";

export type CheckRequest={program:Program;analysis:Analysis;options:CompileOptions};
export type Checked={view:FunctionView; result?:Ty; needs:Map<string,Span>};

export const check=(request:CheckRequest):ProgramCodegenView=> new World(request).build();

export class World {
  readonly types:Types;
  readonly catalog:Catalog;
  readonly functions:Checked[]=[];
  readonly tests:ProgramCodegenView["tests"]=[];
  readonly cache=new Map<string,Checked>();
  readonly exports=new Map<FnDecl,string>();
  readonly metadata=new Map<string,Partial<TypeInfo>>();
  readonly dynamic:{sig:Signature;targets:Record<string,string>}[]=[];
  readonly receivers=new Set<Ty>();
  readonly program:Program;
  readonly analysis:Analysis;
  readonly options:CompileOptions;

  constructor({program,analysis,options}:CheckRequest,context?:Catalog){
    this.program=program; this.analysis=analysis; this.options=options;
    this.types=context?.types??new Types(program);
    this.catalog=context??new Catalog(this.types,program);
  }

  build():ProgramCodegenView {
    validateDeclarations(this);
    validateTemplates(new World(this,this.catalog));
    const {entry}=this.program;
    for(const [name,refs] of entry.exports) {
      if(refs.length===1 && refs[0]!.decl.kind==="fn") this.exports.set(refs[0]!.decl,name);
    }
    checkConstants(this);
    for(const c of this.catalog.free.values()){
      const {decl,module}=c;
      if(module.trusted || decl.generics.length) continue;
      if(decl.test && this.options.includeTests &&
        (this.options.testScope==="all" || module===entry)) {
        const entryName="$test."+this.tests.length;
        this.exports.set(decl,entryName);
        this.tests.push({entryName,title:decl.test,span:decl.span});
      }
      this.function(this.catalog.signature(c));
    }
    for(const impl of this.catalog.impls){
      if(impl.module.trusted || impl.env.size) continue;
      for(const decl of impl.decl.methods){
        if(decl.generics.length) continue;
        this.function(this.catalog.signature({...impl,receiver:impl.target,decl}));
      }
    }
    linkData(this);
    this.linkKeys();
    this.resolveDispatch();
    checkConstantDependencies(this);
    const types=Object.create(null) as Record<string,TypeInfo>;
    for(const t of this.types.table.values()){
      if(t.kind==="param" || t.kind==="intersection" || t.id.startsWith("$") || hasParam(t)) continue;
      const info:TypeInfo={kind:t.kind,name:t.name,doc:t.origin?.decl.doc,...this.metadata.get(t.id)};
      if(t.args.length) info.args=t.args.map(x=>x.id);
      if(t.kind==="union") info.variants=t.variants.map(x=>x.id);
      if(t.fields.length || t.kind==="object" || t.kind==="record") info.fields=t.fields.map(f=>({
        name:f.name,type:f.type.id,optional:f.optional,doc:f.decl?.doc,private:f.decl?!f.decl.pub:false,
      }));
      types[t.id]=info;
    }
    linkShapes(this, types);
    return {types,functions:this.functions.map(f=>f.view),tests:this.tests};
  }

  /** Custom key witnesses are selected per concrete specialization, even
   * when the implementation itself is generic. */
  private linkKeys(){
    const candidates=this.catalog.impls.filter(i=>i.trait?.origin?.id==="Eq" || i.trait?.origin?.id==="Hash");
    if(!candidates.length) return;
    for(const t of this.types.table.values()) {
      if(hasParam(t) || t.id.startsWith("$")) continue;
      for (const impl of candidates) {
        const concrete=this.catalog.match(impl,t);
        if(!concrete || concrete.trait?.args[0]?.id!==t.id) continue;
        const key=concrete.trait.name==="Eq"?"equality":"hash";
        const decl=impl.decl.methods.find(m=>m.name===(key==="hash"?"hash":"eq"))!;
        const f=this.function(this.catalog.signature({...concrete,receiver:t,decl}));
        this.metadata.set(t.id,{...this.metadata.get(t.id),[key]:f.view.id});
      }
    }
  }

  resolveDispatch() {
    let prior=-1;
    while(prior!==this.receivers.size){
      prior=this.receivers.size;
      for(const {sig,targets} of this.dynamic){
        for(const receiver of this.receivers){
          if(targets[receiver.id] || !this.catalog.implements(receiver,sig.trait!)) continue;
          const candidates=this.catalog.methods(receiver,sig.decl.name,sig.trait)[1]!;
          const c=candidates.find(x=>this.catalog.matchesRequirement(x,sig));
          if(!c) fail(sig.decl.span,"Missing implementation of "+sig.decl.name+" for "+receiver.id,"trait");
          targets[receiver.id]=this.function(this.catalog.signature(c)).view.id;
        }
      }
    }
  }

  create(span:Span,params:string[],result?:Ty):Checked {
    const id="$f"+this.functions.length;
    const view:FunctionView={span,id,params,locals:[],effects:[],result:result?.id??"void",body:unit(span)};
    const fn={view,result,needs:new Map<string,Span>()};
    this.functions.push(fn);
    return fn;
  }

  function(sig:Signature):Checked {
    const {decl,module}=sig;
    const key=[module.name,decl.span.start,sig.receiver?.id,...[...sig.env.values()].map(layoutKey),
      ...sig.params.map(p=>p.type.id)].join(";");
    const hit=this.cache.get(key);
    if(hit){
      if(!hit.result) fail(decl.span,"Recursive function needs an explicit result type");
      return hit;
    }
    const params=sig.params.map(p=>p.decl.mutable?"$place":p.decl.optional?this.types.optional(p.type).id:p.type.id);
    const fn=this.create(decl.span,params,decl.test?this.types.get("void"):sig.result);
    fn.view.exportName=decl.generics.length?undefined:this.exports.get(decl);
    fn.view.debugName=module.name+"::"+decl.name;
    this.cache.set(key,fn);
    const body=new Body(this,fn,sig);
    body.parameters(sig.params);
    const external=decl.attrs.find(a=>a.name==="external");
    const args=params.map((t,i)=>get(decl.span,i,t));
    const value=decl.body?body.expr(decl.body,fn.result,fn.result?.id==="void"):
      external?foreign(body,sig,external.args.id!,args):
      module.trusted && decl.attrs.some(a=>a.name==="intrinsic")?emitCall(body,sig,args,decl.span):
      fail(decl.span,"Function "+decl.name+" needs a body");
    body.finish(value);
    if(!decl.result && !decl.test){
      const def=this.analysis.definitions.find(d=>d.span===(decl.nameSpan??decl.span));
      if(def) {def.type=display(fn.result!);def.signature+=" -> "+def.type;}
    }
    this.verifyRow(sig,fn);
    return fn;
  }

  verifyRow(sig:Signature,fn:Checked) {
    const {decl,trait}=sig;
    const req=trait && this.catalog.requirements(trait).find(c=>c.decl.name===decl.name && this.catalog.matchesRequirement(sig,c));
    const limit=req?this.catalog.signature(req).row??{open:false,types:[]}:sig.row;
    for(const [id,span] of fn.needs){
      if(limit && !limit.open && !limit.types.some(t=>t.id===id))
        fail(span,"Effect "+id+" is outside the declared row","effect");
      const exported=this.program.api.has(decl) || decl.pub && sig.receiver?.origin && this.program.api.has(sig.receiver.origin.decl);
      const forwarded=sig.params.some(p=>p.type.fn?.row?.types.some(t=>t.id===id));
      if(exported && !forwarded && !sig.row?.types.some(t=>t.id===id))
        fail(decl.nameSpan??decl.span,"Exported function must declare effect "+id,"effect");
    }
  }
}
