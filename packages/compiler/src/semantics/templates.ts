import type { Candidate, Signature } from "./catalog.js";
import type { World } from "./check.js";
import { Body } from "./body.js";
import { get } from "./ir.js";
import { parameterType } from "./types.js";

/** Validate declarations independently of their eventual use sites. Abstract
 * parameters keep their constraints here. These symbolic bodies never enter
 * the concrete function table consumed by the backend. */
export function validateTemplates(world: World) {
  const { catalog } = world;
  for (const c of catalog.free.values()) validate(world, c);
  for (const impl of catalog.impls) {
    if (impl.module.trusted) continue;
    for (const decl of impl.decl.methods)
      validate(world, { ...impl, receiver: impl.target, decl });
  }
  for (const trait of catalog.traits)
    for (const method of catalog.requirements(trait))
      validate(world, method, true);
}

function validate(world: World, c: Candidate, requirement = false) {
  if (c.module.trusted) return;
  const generic = c.decl.generics.length || c.env.size;
  const defaults = c.decl.params.some((p) => p.default);
  if (!defaults && !generic && !requirement) return;
  const env = world.types.variables(c.decl.generics, c.module, c.env);
  const sig = world.catalog.signature({ ...c, env });
  if (defaults) checkDefaults(world, sig);
  if ((generic || requirement) && c.decl.body) world.declaration(sig);
}

/** Defaults are evaluated in declaration order with read-only views of
 * preceding arguments. Their requirements matter at a call only if omitted. */
function checkDefaults(world: World, sig: Signature) {
  const fn = world.create(sig.decl.span, []);
  const body = new Body(world, fn, sig);
  for (const [i, p] of sig.params.entries()) {
    const decl = p.decl;
    if (decl.default)
      body.coerce(body.expr(decl.default, p.type), p.type, decl.default.span);
    const type = parameterType(p, world.types);
    body.locals.set(decl.name, {
      span: decl.nameSpan ?? decl.span,
      value: { type, ir: get(decl.span, i, type.id) },
    });
  }
  world.verifyRow(sig, fn);
}
