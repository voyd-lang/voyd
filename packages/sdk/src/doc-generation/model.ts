export type DocumentationModel = {
  entryModule: string;
  modules: ModuleDocumentationSection[];
};
export type ModuleDocumentationSection = {
  id: string;
  documentation?: string;
  items: DocumentationItem[];
};
export type DocumentationItem = DocumentationMember & {
  kind:
    | "fn"
    | "mod"
    | "impl"
    | "object"
    | "union"
    | "trait"
    | "const"
    | "alias";
  members: DocumentationMember[];
};
export type DocumentationMember = {
  name: string;
  signature: string;
  /** UTF-16 ranges in the displayed signature. A type parameter has no public target. */
  references?: { start: number; end: number; target?: string }[];
  documentation?: string;
  parameterDocs?: { name: string; documentation: string }[];
};
