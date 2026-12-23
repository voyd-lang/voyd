import type { Declaration, FnDecl } from "../parser/ast.js";
import { fail } from "../source.js";
import type { Program, SymbolRef } from "./modules.js";
import { byName, distinct, same, type Effects, type Parameter, type Scope, type Ty, type Types } from "./types.js";
import { infer, Relations, substitute } from "./relations.js";

export type Candidate = Scope & {
  decl: FnDecl;
  receiver?: Ty;
  trait?: Ty;
  /** Calls through an existential receiver dispatch on the dynamic type. */
  dynamic?: boolean;
  operation?: boolean;
};
export type Signature = Candidate & {
  params: Parameter[];
  result?: Ty;
  row?: Effects;
  chain: boolean;
};
export type Implementation = Scope & { decl:Declaration<"impl">; target:Ty; trait?:Ty };

export class Catalog {
  readonly impls:Implementation[]=[];
  readonly relations:Relations;
  readonly free=new Map<FnDecl,Candidate>();
  readonly traits:Ty[]=[];
  private active=new Set<string>();

  constructor(readonly types:Types, readonly program:Program) {
    this.relations=new Relations(types,(a,b)=>this.implements(a,b));
    for(const module of program.modules) for(const decl of module.ast.declarations){
      const scope={module,env:new Map<string,Ty>()};
      if(decl.kind==="fn") this.free.set(decl,{...scope,decl});
      if(decl.kind==="impl"){
        scope.env=types.variables(decl.generics,module);
        const target=types.resolve(decl.target,scope);
        const trait=decl.trait && types.resolve(decl.trait,scope);
        if(trait && trait.kind!=="trait") fail(decl.span,"An implementation requires a trait","trait");
        this.impls.push({...scope,decl,target,trait});
      }
      if(decl.kind==="trait"){
        const ref=byName(module,decl.name)!;
        const env=types.variables(decl.generics,module);
        this.traits.push(types.instantiate(ref,[...env.values()],decl.span));
      }
    }
  }

  signature(c:Candidate):Signature {
    const {decl,receiver}=c;
    const params=this.types.params(decl.params,c,receiver);
    const result=decl.result ? this.types.resolve(decl.result,c) : undefined;
    const chain=result?.id==="~self";
    if(chain && !(receiver && params[0]?.decl.name==="self" && params[0].decl.mutable))
      fail(decl.span,"Chaining -> ~self requires a mutable method receiver","access");
    return {...c,params,result:chain?this.types.get("void"):result,chain,row:this.types.row(decl.row,c)};
  }

  methods(receiver:Ty, name:string, selected?:Ty):Candidate[][] {
    const inherent:Candidate[]=[], traits:Candidate[]=[];
    for(const impl of this.impls){
      if(!impl.decl.methods.some(d=>d.name===name) && !impl.trait) continue;
      if(selected && selected.origin?.id!==impl.trait?.origin?.id) continue;
      const concrete=this.match(impl,receiver);
      if(!concrete || (selected && !same(selected,concrete.trait!))) continue;
      const {module,env,trait}=concrete;
      for(const decl of impl.decl.methods.filter(d=>d.name===name))
        (trait?traits:inherent).push({decl,module,env,receiver,trait});
      if(trait) for(const req of this.requirements(trait)){
        if(req.decl.name!==name || !req.decl.body) continue;
        if(!impl.decl.methods.some(d=>d.name===name && this.matchesRequirement({...concrete,decl:d,receiver},req)))
          traits.push({...req,receiver});
      }
    }
    if(receiver.kind==="trait" || receiver.kind==="param" || receiver.kind==="intersection"){
      for(const trait of this.dependencies(receiver)){
        if(selected && !same(selected,trait)) continue;
        for(const req of this.requirements(trait)) if(req.decl.name===name)
          traits.push({...req,receiver,dynamic:true});
      }
    }
    return [inherent,traits];
  }

  requirements(trait:Ty):Candidate[] {
    const origin=trait.origin;
    if(origin?.decl.kind!=="trait") return [];
    const env=new Map(origin.decl.generics.map((g,i)=>[g.name,trait.args[i]!]));
    return origin.decl.methods.map(decl=>({module:origin.module,env,decl,trait,receiver:trait}));
  }

  dependencies(t:Ty, seen=new Set<string>()):Ty[] {
    if(seen.has(t.id)) return [];
    seen.add(t.id);
    if(t.kind==="param") return t.bound ? this.dependencies(t.bound,seen):[];
    if(t.kind==="intersection") return distinct(t.args.flatMap(a=>this.dependencies(a,seen)));
    if(t.kind!=="trait") return [];
    const origin=t.origin!;
    if(origin.decl.kind!=="trait" || !origin.decl.dependency) return [t];
    const env=new Map(origin.decl.generics.map((g,i)=>[g.name,t.args[i]!]));
    const dependency=this.types.resolve(origin.decl.dependency,{module:origin.module,env});
    return [t,...this.dependencies(dependency,seen)];
  }

  implements(t:Ty,trait:Ty):boolean {
    if(this.dependencies(t).some(d=>same(d,trait))) return true;
    if((trait.origin?.id==="Eq" || trait.origin?.id==="Hash") && same(trait.args[0]!,t) && this.derives(t,trait.name)) return true;
    const key=t.id+" as "+trait.id;
    if(this.active.has(key)) return false;
    this.active.add(key);
    try{
      return this.impls.some(i=>i.trait?.origin?.id===trait.origin?.id && this.match(i,t)?.trait?.id===trait.id);
    } finally { this.active.delete(key); }
  }

  derives(t:Ty,kind:string,seen=new Set<string>()):boolean {
    if(seen.has(t.id)) return true;
    seen.add(t.id);
    if(t.kind==="fn" || t.kind==="trait" || t.kind==="param") return false;
    if(t.origin?.id==="Ref") return true;
    const check=(v:Ty)=>this.derives(v,kind,seen);
    if(t.kind==="builtin") return ["StringSlice","Bytes","Array","FixedArray","Range"].includes(t.name) && t.args.every(check);
    return t.fields.every(f=>check(f.type)) && t.variants.every(check);
  }

  match(i:Implementation,receiver:Ty):Implementation|undefined {
    if(i.target.kind!=="param" && i.target.origin?.id!==receiver.origin?.id) return;
    if(i.env.size===0) return same(i.target,receiver) ? i : undefined;
    const slots=new Map<string,Ty>();
    infer(i.target,receiver,slots);
    const target=substitute(this.types,i.target,slots);
    if(!same(target,receiver)) return;
    const env=new Map<string,Ty>();
    for(const [name,param] of i.env) {
      const actual=slots.get(param.id);
      if(!actual) return;
      if(param.bound && !this.relations.fits(actual,substitute(this.types,param.bound,slots),i.module)) return;
      env.set(name,actual);
    }
    return {...i,env,target,trait:i.trait && substitute(this.types,i.trait,slots)};
  }
  matchesRequirement(c:Candidate,req:Candidate):boolean {
    const params=this.types.params(c.decl.params,c,c.receiver);
    const expected=this.types.params(req.decl.params,req,c.receiver);
    return params.length===expected.length && params.every((p,i)=>{
      const q=expected[i]!;
      return same(p.type,q.type) && p.decl.label===q.decl.label && p.decl.mutable===q.decl.mutable &&
        p.decl.optional===q.decl.optional;
    });
  }
  fromRef(ref:SymbolRef):Candidate[] {
    if(ref.decl.kind!=="fn") return [];
    if(!ref.owner) return [this.free.get(ref.decl)!];
    const trait=this.types.instantiate(ref.owner,[],ref.decl.span);
    return this.requirements(trait).filter(c=>c.decl===ref.decl).map(c=>({...c,operation:true}));
  }
}
