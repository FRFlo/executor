// ---------------------------------------------------------------------------
// Running saved scripts — `tools.scripts.<name>(args)`.
//
// A script runs in its own sandbox, through the same `CodeExecutor`, with an
// invoker the engine builds from the same parts as the caller's. Nothing here
// decides what a script may do: each tool it calls is checked on its own, and
// one that needs approval pauses the whole execution as if called directly.
// ---------------------------------------------------------------------------

import { Validator } from "@cfworker/json-schema";
import {
  recoverExecutionBody,
  stripTypeScript,
  type CodeExecutor,
  type ExecuteOutputItem,
  type ExecuteResult,
  type SandboxToolInvoker,
} from "@executor-js/codemode-core";
import { ToolResult, type Executor, type ScriptInputSchema } from "@executor-js/sdk/core";
import { Effect, Result } from "effect";
import type * as Cause from "effect/Cause";

import { ExecutionToolError } from "./errors";

/** Each level holds a live sandbox while it waits on the next one. */
const MAX_SCRIPT_DEPTH = 5;

/** What scripts emitted and logged during one execution, for its result. */
export type ScriptOutput = {
  readonly output: ExecuteOutputItem[];
  readonly logs: string[];
};

/** Add what nested scripts emitted and logged to the execution's own result.
 *  Script items come first: the caller usually emits after its calls return. */
export const withScriptOutput = (result: ExecuteResult, scripts: ScriptOutput): ExecuteResult => ({
  ...result,
  ...(scripts.output.length > 0 ? { output: [...scripts.output, ...(result.output ?? [])] } : {}),
  ...(scripts.logs.length > 0 ? { logs: [...scripts.logs, ...(result.logs ?? [])] } : {}),
});

/**
 * Source text for a JSON value in generated `execute` code. The sandbox parses
 * it from a string, so no value can become code. Backticks are escaped because
 * code recovery looks for Markdown fences in the whole source.
 */
export const jsonValueSource = (value: unknown): string =>
  `JSON.parse(${JSON.stringify(JSON.stringify(value)).replaceAll("`", "\\u0060")})`;

/**
 * The code one run executes: the script with `args` in scope, also passed to it
 * when the script is written as a function.
 */
const scriptRunCode = (code: string, args: unknown): string =>
  [
    `const args = ${jsonValueSource(args)};`,
    "return await (async () => {",
    recoverExecutionBody(code, "args"),
    "})();",
  ].join("\n");

const errorMessage = (cause: unknown): string =>
  // oxlint-disable-next-line executor/no-instanceof-error, executor/no-unknown-error-message -- boundary: parser and schema-validator exceptions describe the caller's own input
  cause instanceof Error ? cause.message : String(cause);

/** Why this source cannot be saved, or null when it parses. */
export const scriptCodeProblem = (code: string): string | null =>
  Result.match(
    Result.try({ try: () => stripTypeScript(scriptRunCode(code, {})), catch: errorMessage }),
    { onSuccess: () => null, onFailure: (message) => message },
  );

const inputProblem = (schema: ScriptInputSchema, args: unknown): string | null =>
  Result.match(
    Result.try({
      try: () => new Validator(schema, "2020-12", false).validate(args),
      catch: errorMessage,
    }),
    {
      onFailure: (message) => `the input schema is not usable: ${message}`,
      onSuccess: (checked) =>
        checked.valid
          ? null
          : checked.errors.map((unit) => `${unit.instanceLocation}: ${unit.error}`).join("; "),
    },
  );

/** Why this input schema cannot be saved, or null. A script always receives one
 *  object, so a schema for anything else could never be satisfied. */
export const scriptInputSchemaProblem = (schema: ScriptInputSchema): string | null => {
  if (schema.type !== "object") return 'inputSchema must have type "object".';
  return Result.match(
    Result.try({
      try: () => new Validator(schema, "2020-12").validate({}),
      catch: errorMessage,
    }),
    { onSuccess: () => null, onFailure: (message) => `inputSchema is not usable: ${message}` },
  );
};

export const makeScriptRunner =
  <E extends Cause.YieldableError>(options: {
    readonly scripts: Pick<Executor["scripts"], "get">;
    readonly codeExecutor: CodeExecutor<E>;
    readonly output: ScriptOutput;
    readonly callers: readonly string[];
    readonly invokerFor: (callers: readonly string[]) => SandboxToolInvoker;
  }) =>
  (name: string, rawArgs: unknown): Effect.Effect<unknown, ExecutionToolError> =>
    Effect.gen(function* () {
      const args = rawArgs ?? {};
      const chain = [...options.callers, name];
      if (options.callers.includes(name) || chain.length > MAX_SCRIPT_DEPTH) {
        return ToolResult.fail({
          code: "script_recursion",
          message: `Script call refused: ${chain.join(" -> ")}. A script cannot call itself, directly or through another script, and calls nest at most ${MAX_SCRIPT_DEPTH} deep.`,
        });
      }

      const script = yield* options.scripts
        .get(name)
        .pipe(Effect.catchTag("ScriptNotFoundError", () => Effect.succeed(null)));
      if (script === null) {
        return ToolResult.fail({
          code: "script_not_found",
          message: `No script named "${name}".`,
        });
      }

      if (typeof args !== "object" || Array.isArray(args)) {
        return ToolResult.fail({
          code: "invalid_script_arguments",
          message: `Script "${name}" takes a single object of arguments.`,
        });
      }
      const problem = script.inputSchema === null ? null : inputProblem(script.inputSchema, args);
      if (problem !== null) {
        return ToolResult.fail({
          code: "invalid_script_arguments",
          message: `Invalid arguments for script "${name}": ${problem}`,
        });
      }

      const result = yield* options.codeExecutor.execute(
        scriptRunCode(script.code, args),
        options.invokerFor(chain),
      );
      options.output.output.push(...(result.output ?? []));
      options.output.logs.push(...(result.logs ?? []));
      return result.error
        ? ToolResult.fail({
            code: "script_failed",
            message: `Script "${name}" failed: ${result.error}`,
          })
        : ToolResult.ok(result.result ?? null);
    }).pipe(
      Effect.tapError((cause) => Effect.logError("script run failed", cause)),
      // Storage and runtime faults stay opaque to sandbox code, as they do for
      // any other tool.
      Effect.mapError((cause) => new ExecutionToolError({ message: "Internal tool error", cause })),
      Effect.withSpan("mcp.tool.dispatch", {
        attributes: {
          "mcp.tool.name": `scripts.${name}`,
          "executor.script.depth": options.callers.length,
        },
      }),
    );
