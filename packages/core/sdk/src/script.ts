// ---------------------------------------------------------------------------
// Scripts — saved `execute` code. Row → public projection plus the operation
// inputs; the executor stitches these into `executor.scripts` and the core
// `scripts` HTTP group.
//
// A script is source, a name, a description and an optional JSON Schema for its
// input. It stores no authority: running one goes through the same sandbox,
// policies and approvals as code typed into `execute`. Owner-scoped exactly
// like an artifact, and created at the `user` tier.
// ---------------------------------------------------------------------------

import { Option, Schema } from "effect";

import type { ScriptRow, ScriptSummaryRow } from "./core-schema";
import { ScriptName, type Owner } from "./ids";

/** A JSON Schema object describing a script's single input object. */
export const ScriptInputSchema = Schema.Record(Schema.String, Schema.Unknown);
export type ScriptInputSchema = typeof ScriptInputSchema.Type;

export interface Script {
  /** The address: `tools.scripts.<name>(args)`. Unique per owner. */
  readonly name: ScriptName;
  readonly owner: Owner;
  /** What the script does. Agents find it by this. */
  readonly description: string;
  /** Checked against the arguments before every run. Null means unchecked. */
  readonly inputSchema: ScriptInputSchema | null;
  /** The `execute` source. Only the full read carries it. */
  readonly code: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What a list returns: everything except the source and the input schema. */
export type ScriptSummary = Omit<Script, "code" | "inputSchema">;

export interface CreateScriptInput {
  readonly name: ScriptName;
  readonly description: string;
  readonly code: string;
  readonly inputSchema?: ScriptInputSchema | null;
}

/** Omitted fields keep their stored value. The name is the address callers
 *  use, so it cannot be changed in place. */
export interface UpdateScriptInput {
  readonly name: string;
  readonly description?: string;
  readonly code?: string;
  readonly inputSchema?: ScriptInputSchema | null;
}

export interface RemoveScriptInput {
  readonly name: string;
}

const decodeInputSchema = Schema.decodeUnknownOption(ScriptInputSchema);
const decodeJsonString = Schema.decodeUnknownOption(Schema.UnknownFromJsonString);

/**
 * JSON arrives as an object on Postgres and as a string on SQLite. A value that
 * is present but undecodable means corruption, and becomes a schema nothing
 * satisfies: reading it as "no schema" would silently drop the check.
 */
const inputSchemaFromColumn = (value: unknown): ScriptInputSchema | null => {
  if (value === null || value === undefined) return null;
  const json = typeof value === "string" ? decodeJsonString(value) : Option.some(value);
  return Option.flatMap(json, decodeInputSchema).pipe(Option.getOrElse(() => ({ not: {} })));
};

const asDate = (value: Date | number | string): Date =>
  value instanceof Date ? value : new Date(value);

export const rowToScriptSummary = (row: ScriptSummaryRow): ScriptSummary => ({
  name: ScriptName.make(row.name),
  owner: row.owner as Owner,
  description: row.description,
  createdAt: asDate(row.created_at),
  updatedAt: asDate(row.updated_at),
});

export const rowToScript = (row: ScriptRow): Script => ({
  ...rowToScriptSummary(row),
  code: row.code,
  inputSchema: inputSchemaFromColumn(row.input_schema),
});
