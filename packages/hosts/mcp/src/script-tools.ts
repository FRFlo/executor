// ---------------------------------------------------------------------------
// The MCP tools for saved scripts: create, edit, list, show, delete and run.
//
// `run-script` is `execute` running `tools.scripts.<name>(args)`. It takes the
// caller's `executeCode`, so approvals, `resume` and result formatting are the
// same as for code sent to `execute`.
// ---------------------------------------------------------------------------

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Effect, Predicate } from "effect";
import * as z from "zod";

import {
  SCRIPT_NAME_PATTERN,
  ScriptName,
  isScriptName,
  type Executor,
  type Script,
} from "@executor-js/sdk";
import {
  jsonValueSource,
  scriptCodeProblem,
  scriptInputSchemaProblem,
} from "@executor-js/execution";

/** The scoped executor's script operations. Hosts pass `executor.scripts`. */
export type McpScriptsPort = Executor["scripts"];

const textResult = (text: string, structuredContent: Record<string, unknown>): CallToolResult => ({
  content: [{ type: "text", text }],
  structuredContent,
});

const errorResult = (error: string, message: string): CallToolResult => ({
  ...textResult(message, { status: "error", error, message }),
  isError: true,
});

const notFound = (name: string) =>
  errorResult(
    "script_not_found",
    `No script named "${name}". Call list-scripts to see what is saved.`,
  );

const scriptFields = (script: Script): Record<string, unknown> => ({
  name: script.name,
  description: script.description,
  inputSchema: script.inputSchema,
  code: script.code,
  updatedAt: script.updatedAt.toISOString(),
});

/** Why this source or schema cannot be saved, or null. */
const rejection = (input: {
  readonly code?: string;
  readonly inputSchema?: Record<string, unknown> | null;
}): CallToolResult | null => {
  const codeProblem = input.code === undefined ? null : scriptCodeProblem(input.code);
  if (codeProblem !== null) {
    return errorResult(
      "invalid_script",
      `Script not saved, the code does not parse: ${codeProblem}`,
    );
  }
  const schemaProblem = input.inputSchema ? scriptInputSchemaProblem(input.inputSchema) : null;
  return schemaProblem === null
    ? null
    : errorResult("invalid_script", `Script not saved: ${schemaProblem}`);
};

/**
 * The code `run-script` executes. A failed script throws, so the run is
 * reported as an error whether it finishes at once or after a `resume`.
 */
const runScriptCode = (name: string, args: Record<string, unknown> | undefined): string =>
  [
    `const result = await tools.scripts[${JSON.stringify(name)}](${jsonValueSource(args ?? {})});`,
    "if (!result.ok) throw new Error(result.error.code + ': ' + result.error.message);",
    "return result.data;",
  ].join("\n");

const nameInput = z.string().regex(SCRIPT_NAME_PATTERN);
const inputSchemaInput = z.record(z.string(), z.unknown());

export const registerScriptTools = <Extra>(
  server: McpServer,
  scripts: McpScriptsPort,
  executeCode: (code: string, extra: Extra) => Effect.Effect<CallToolResult, unknown>,
  /** Runs a handler's effect at the SDK's promise edge. */
  run: (effect: Effect.Effect<CallToolResult, unknown>, extra: Extra) => Promise<CallToolResult>,
): Effect.Effect<void> => {
  const handle = (
    tool: string,
    name: string | undefined,
    effect: Effect.Effect<CallToolResult, unknown>,
    extra: unknown,
  ) =>
    run(
      effect.pipe(
        Effect.catchIf(
          (error) => Predicate.isTagged(error, "ScriptNotFoundError"),
          () => Effect.succeed(notFound(name ?? "")),
        ),
        Effect.withSpan(`mcp.host.tool.${tool.replaceAll("-", "_")}`, {
          attributes: {
            "mcp.tool.name": tool,
            ...(name === undefined ? {} : { "mcp.script.name": name }),
          },
        }),
      ),
      // Every tool is registered on the same server, so this is its `extra`.
      extra as Extra,
    );

  return Effect.sync(() => {
    server.registerTool(
      "create-script",
      {
        description: [
          "Save `execute` code under a name so it can be run again without rewriting it.",
          'Call `skills({ name: "scripts" })` for the full guide. Test the code with `execute` first.',
          "The code reads its input from `args`. Declare that input in `inputSchema`. Tools it calls still ask for approval on every run.",
        ].join("\n"),
        inputSchema: {
          name: nameInput.describe(
            "How the script is called: `tools.scripts.<name>(args)`. Letters, digits and underscores.",
          ),
          description: z
            .string()
            .trim()
            .min(1)
            .describe("What the script does, in a sentence. Used to find it again."),
          code: z
            .string()
            .trim()
            .min(1)
            .describe("The code, exactly as you would send it to `execute`."),
          inputSchema: inputSchemaInput
            .optional()
            .describe(
              'JSON Schema of `args`, with type "object". Arguments are checked against it before every run.',
            ),
        },
      },
      ({ name, description, code, inputSchema }, extra) =>
        handle(
          "create-script",
          name,
          Effect.gen(function* () {
            if (!isScriptName(name)) {
              return errorResult("invalid_script", `"${name}" cannot be used as a script name.`);
            }
            const rejected = rejection({ code, inputSchema });
            if (rejected) return rejected;
            const saved = yield* scripts.create({
              name: ScriptName.make(name),
              description,
              code,
              inputSchema,
            });
            return textResult(
              `Saved. Run it with run-script, or from execute with tools.scripts.${saved.name}(args).`,
              { status: "saved", name: saved.name },
            );
          }).pipe(
            Effect.catchIf(
              (error) => Predicate.isTagged(error, "ScriptAlreadyExistsError"),
              () =>
                Effect.succeed(
                  errorResult(
                    "script_exists",
                    `A script named "${name}" already exists. Use edit-script to change it, or pick another name.`,
                  ),
                ),
            ),
          ),
          extra,
        ),
    );

    server.registerTool(
      "edit-script",
      {
        description:
          "Change a saved script. Omitted fields keep their value; `code` and `inputSchema` replace the stored ones whole, so call show-script first.",
        inputSchema: {
          name: z.string().describe("The script to change, from list-scripts."),
          description: z.string().trim().min(1).optional(),
          code: z.string().trim().min(1).optional().describe("The complete new code."),
          inputSchema: inputSchemaInput
            .nullable()
            .optional()
            .describe("The complete new input schema, or null to stop checking arguments."),
        },
      },
      ({ name, description, code, inputSchema }, extra) =>
        handle(
          "edit-script",
          name,
          Effect.gen(function* () {
            const rejected = rejection({ code, inputSchema });
            if (rejected) return rejected;
            const saved = yield* scripts.update({ name, description, code, inputSchema });
            return textResult(`Updated ${saved.name}.`, { status: "saved", name: saved.name });
          }),
          extra,
        ),
    );

    server.registerTool(
      "list-scripts",
      {
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        description:
          "List the saved scripts for this account, newest first. Check here before writing code for a task that may already have one.",
        inputSchema: {},
      },
      (_args, extra) =>
        handle(
          "list-scripts",
          undefined,
          scripts.list().pipe(
            Effect.map((all) =>
              textResult(
                all.length === 0
                  ? "No saved scripts yet. Use create-script to make one."
                  : all.map((script) => `- ${script.name}: ${script.description}`).join("\n"),
                {
                  scripts: all.map((script) => ({
                    name: script.name,
                    description: script.description,
                    updatedAt: script.updatedAt.toISOString(),
                  })),
                },
              ),
            ),
          ),
          extra,
        ),
    );

    server.registerTool(
      "show-script",
      {
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        description: "Read a saved script: its description, input schema and code.",
        inputSchema: { name: z.string().describe("The script's name, from list-scripts.") },
      },
      ({ name }, extra) =>
        handle(
          "show-script",
          name,
          scripts.get(name).pipe(
            Effect.map((script) => {
              const fields = scriptFields(script);
              return textResult(JSON.stringify(fields, null, 2), fields);
            }),
          ),
          extra,
        ),
    );

    server.registerTool(
      "delete-script",
      {
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        description: "Delete a saved script. This cannot be undone.",
        inputSchema: { name: z.string().describe("The script's name, from list-scripts.") },
      },
      ({ name }, extra) =>
        handle(
          "delete-script",
          name,
          scripts
            .remove({ name })
            .pipe(Effect.as(textResult(`Deleted ${name}.`, { status: "deleted", name }))),
          extra,
        ),
    );

    server.registerTool(
      "run-script",
      {
        description:
          "Run a saved script and return its result. It runs like the same code sent to `execute`: a tool that needs approval pauses it, and `resume` continues it.",
        inputSchema: {
          name: z.string().describe("The script's name, from list-scripts."),
          args: z
            .record(z.string(), z.unknown())
            .optional()
            .describe("The script's input. show-script gives its schema."),
        },
      },
      ({ name, args }, extra) =>
        handle("run-script", name, executeCode(runScriptCode(name, args), extra as Extra), extra),
    );
  }).pipe(
    Effect.withSpan("mcp.host.register_tool", { attributes: { "mcp.tool.name": "scripts" } }),
  );
};
