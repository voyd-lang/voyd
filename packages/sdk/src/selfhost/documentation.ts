import type { Diagnostic } from "../diagnostics.js";
import type {
  DocumentationItem,
  DocumentationMember,
  DocumentationModel,
} from "../doc-generation/model.js";

/** Adapt the guest's uniform records to the SDK's optional JSON fields. */
export function documentationOf({
  entry,
  modules,
  diagnostics,
}: Documentation): {
  model: DocumentationModel;
  diagnostics: Diagnostic[];
} {
  return {
    diagnostics,
    model: {
      entryModule: entry,
      modules: modules.map(({ id, doc, items }) => ({
        id,
        documentation: doc || undefined,
        items: items.map(({ declaration, members }) => {
          const { name, kind } = declaration;
          return {
            name,
            kind,
            ...details(declaration),
            members: members.map((member) => ({
              name: member.name,
              ...details(member),
            })),
          };
        }),
      })),
    },
  };
}

type Member = {
  kind: string;
  name: string;
  signature: string;
  doc: string;
  references?: DocumentationMember["references"];
  params: NonNullable<DocumentationMember["parameterDocs"]>;
};
export type Documentation = {
  diagnostics: Diagnostic[];
  entry: string;
  modules: {
    id: string;
    doc: string;
    items: {
      declaration: Member & { kind: DocumentationItem["kind"] };
      members: Member[];
    }[];
  }[];
};

function details({ kind, signature, doc, params, references }: Member) {
  return {
    signature,
    references: references?.length
      ? references.map(({ start, end, target }) => ({
          start,
          end,
          target: target || undefined,
        }))
      : undefined,
    documentation: doc || undefined,
    parameterDocs: kind === "fn" ? params : undefined,
  };
}
