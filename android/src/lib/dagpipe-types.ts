export interface DagpipeResultOk {
  ok: true;
  outputs: Record<string, unknown>;
}

export interface DagpipeResultError {
  ok: false;
  error: string;
}

export type DagpipeResult = DagpipeResultOk | DagpipeResultError;

export interface DagpipeCompileResult {
  ok: boolean;
  graphs?: string[];
  error?: string;
}

export interface DagpipeInspectionResult {
  ok: boolean;
  commands?: Array<{
    command: string;
    aliases: string[];
    object: string;
    via: [string, string, string] | null;
    delegate_help: boolean;
    usage: string;
  }>;
  objects?: Array<{
    object: string;
    id_field: string;
    authority_store: string;
    derived_views: string;
    owner: string;
    stateful: boolean;
  }>;
  relations?: Array<{
    from: string;
    relation: string;
    to: string;
    cardinality: string;
    direction: string;
  }>;
  execution?: Record<string, unknown[]>;
  graphs?: unknown[];
  seseGraphs?: string[];
  error?: string;
}
