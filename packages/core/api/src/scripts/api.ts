// ---------------------------------------------------------------------------
// Scripts HTTP API — saved `execute` code, as the console reads it.
//
// Read and delete only. Agents write scripts over MCP, and a script is run as
// `tools.scripts.<name>(args)` through the executions API like any other code.
// Owner-scoped: every endpoint sees only what the bound owner scope may see.
// ---------------------------------------------------------------------------

import { HttpApiEndpoint, HttpApiGroup } from "effect/unstable/httpapi";
import { Schema } from "effect";
import {
  InternalError,
  Owner,
  ScriptInputSchema,
  ScriptName,
  ScriptNotFoundError,
} from "@executor-js/sdk/shared";

const ScriptParams = { scriptName: Schema.String };

const ScriptSummaryResponse = Schema.Struct({
  name: ScriptName,
  owner: Owner,
  description: Schema.String,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
});

const ScriptResponse = Schema.Struct({
  ...ScriptSummaryResponse.fields,
  code: Schema.String,
  inputSchema: Schema.NullOr(ScriptInputSchema),
});

const ScriptNotFound = ScriptNotFoundError.annotate({ httpApiStatus: 404 });

export const ScriptsApi = HttpApiGroup.make("scripts")
  .add(
    HttpApiEndpoint.get("list", "/scripts", {
      success: Schema.Array(ScriptSummaryResponse),
      error: InternalError,
    }),
  )
  .add(
    HttpApiEndpoint.get("get", "/scripts/:scriptName", {
      params: ScriptParams,
      success: ScriptResponse,
      error: [InternalError, ScriptNotFound],
    }),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/scripts/:scriptName", {
      params: ScriptParams,
      success: Schema.Struct({ removed: Schema.Boolean }),
      error: [InternalError, ScriptNotFound],
    }),
  );
