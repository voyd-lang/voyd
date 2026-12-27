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
  documentation?: string;
  parameterDocs?: { name: string; documentation: string }[];
};
