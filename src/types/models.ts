export interface Model {
  id: string;
  object: "model" | (string & {});
  created?: number;
  owned_by?: string;
  [key: string]: unknown;
}

export interface ModelList {
  object: "list" | (string & {});
  data: Model[];
}
