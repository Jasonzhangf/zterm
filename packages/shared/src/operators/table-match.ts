import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

export interface GenericTableMatchSpec {
  readonly table: readonly unknown[];
  readonly input: unknown;
  readonly factExprs?: Readonly<Record<string, unknown>>;
  readonly facts?: Readonly<Record<string, unknown>>;
  readonly matchFields?: readonly string[];
  readonly outputFields?: readonly string[];
  readonly outputExprs?: Readonly<Record<string, unknown>>;
  readonly scalarField?: string;
  readonly omitNullFields?: boolean;
  readonly ordered?: boolean;
}

/** Evaluate a cold decision table through the shared Rust policy interpreter. */
export function matchPolicyTable<TOutput>(spec: GenericTableMatchSpec): TOutput {
  return evalNetworkWasm<GenericTableMatchSpec, TOutput>('generic_table_match', spec);
}

const get = (path: string) => ({ $get: path });
const eq = (left: unknown, right: unknown) => ({ $eq: [left, right] });
const ne = (left: unknown, right: unknown) => ({ $ne: [left, right] });
const and = (...items: unknown[]) => ({ $and: items });
const or = (...items: unknown[]) => ({ $or: items });
const not = (value: unknown) => ({ $not: value });
const contains = (items: unknown, needle: unknown) => ({ $contains: [items, needle] });
const when = (cond: unknown, thenExpr: unknown, elseExpr: unknown) => ({
  $if: [cond, thenExpr, elseExpr],
});
const concat = (...items: unknown[]) => ({ $concat: items });
const trim = (value: unknown) => ({ $trim: value });
const mul = (left: unknown, right: unknown) => ({ $mul: [left, right] });
const mod = (left: unknown, right: unknown) => ({ $mod: [left, right] });
const lte = (left: unknown, right: unknown) => ({ $lte: [left, right] });
const add = (left: unknown, right: unknown) => ({ $add: [left, right] });
const floor = (value: unknown) => ({ $floor: value });
const max = (...items: unknown[]) => ({ $max: items });
const min = (...items: unknown[]) => ({ $min: items });
const lt = (left: unknown, right: unknown) => ({ $lt: [left, right] });
const gt = (left: unknown, right: unknown) => ({ $gt: [left, right] });
const gte = (left: unknown, right: unknown) => ({ $gte: [left, right] });

export const tableExpr = { get, eq, ne, and, or, not, contains, when, lt, gt, gte, concat, trim, mul, mod, lte, add, floor, max, min };
