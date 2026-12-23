import type { TypeInfo } from "@voyd-lang/lib/abi.js";
import type { Analysis, CompileOptions, Span } from "../api.js";
import type { FnDecl } from "../parser/ast.js";
import { fail } from "../source.js";
import { Catalog, type Signature } from "./catalog.js";
import type { FunctionView, ProgramCodegenView } from "./codegen-view/index.js";
import type { Program } from "./modules.js";
import { Types, type Ty } from "./types.js";
import { Body } from "./body.js";
import { unit } from "./ir.js";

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
  readonly program:Program;
  readonly analysis:Analysis;
  readonly options:CompileOptions;

  constructor({program,analysis,options}:CheckRequest){
    this.program=program; this.analysis=analysis; this.options=options;
    this.types=new Types(program);
    this.catalog=new Catalog(this.types,program);
  }

  build():ProgramCodegenView {
    const {entry}=this.program;
    for(const [name,refs] of entry.exports) {
      if(refs.length===1 && refs[0]!.decl.kind==="fn") this.exports.set(refs[0]!.decl,name);
    }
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
    const types=Object.create(null) as Record<string,TypeInfo>;
    for(const t of this.types.table.values()){
      if(t.kind==="param" || t.kind==="intersection" || t.id.startsWith("$")) continue;
      const info:TypeInfo={kind:t.kind,name:t.name,doc:t.origin?.decl.doc,...this.metadata.get(t.id)};
      if(t.args.length) info.args=t.args.map(x=>x.id);
      if(t.kind==="union") info.variants=t.variants.map(x=>x.id);
      if(t.fields.length || t.kind==="object" || t.kind==="record") info.fields=t.fields.map(f=>({
        name:f.name,type:f.type.id,optional:f.optional,doc:f.decl?.doc,private:f.decl?!f.decl.pub:false,
      }));
      types[t.id]=info;
    }
    return {types,functions:this.functions.map(f=>f.view),tests:this.tests};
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
    const key=[module.name,decl.span.start,sig.receiver?.id,...[...sig.env.values()].map(x=>x.id),
      ...sig.params.map(p=>p.type.id)].join(";");
    const hit=this.cache.get(key);
    if(hit){
      if(!hit.result) fail(decl.span,"Recursive function needs an explicit result type");
      return hit;
    }
    const params=sig.params.map(p=>p.decl.mutable?"$place":p.decl.optional?this.types.optional(p.type).id:p.type.id);
    const fn=this.create(decl.span,params,decl.test?this.types.get("void"):sig.result);
    fn.view.exportName=this.exports.get(decl);
    this.cache.set(key,fn);
    const body=new Body(this,fn,sig);
    body.parameters(sig.params);
    if(!decl.body) fail(decl.span,"Function "+decl.name+" needs a body");
    const value=body.expr(decl.body,fn.result,fn.result?.id==="void");
    body.finish(value);
    return fn;
  }
}
