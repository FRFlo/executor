import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  ScriptName,
  ToolAddress,
  createExecutor,
  type CreateScriptInput,
  type Executor,
} from "@executor-js/sdk";
import { makeTestConfig } from "@executor-js/sdk/testing";
import { makeQuickJsExecutor } from "@executor-js/runtime-quickjs";

import { createExecutionEngine, type ExecutionResult } from "./engine";
import { scriptCodeProblem, scriptInputSchemaProblem } from "./scripts";

// Scripts end to end: real store, real engine, real QuickJS sandbox.

const setup = Effect.gen(function* () {
  const executor = yield* createExecutor(makeTestConfig({ coreTools: {} }));
  const engine = createExecutionEngine({ executor, codeExecutor: makeQuickJsExecutor() });
  yield* Effect.addFinalizer(() =>
    engine.shutdown.pipe(Effect.andThen(executor.close()), Effect.ignore),
  );
  return { executor, engine };
});

const save = (
  executor: Pick<Executor, "scripts">,
  name: string,
  code: string,
  inputSchema?: CreateScriptInput["inputSchema"],
) =>
  executor.scripts.create({
    name: ScriptName.make(name),
    description: `The ${name} script`,
    code,
    inputSchema,
  });

const valueOf = (outcome: ExecutionResult | null): unknown => {
  expect(outcome?.status).toBe("completed");
  if (outcome?.status !== "completed") return undefined;
  expect(outcome.result.error).toBeUndefined();
  return outcome.result.result;
};

const createPolicyScript = `return await tools.executor.coreTools.policies.create({
  owner: "user", pattern: args.pattern, action: "block",
});`;

describe("tools.scripts.<name>(args)", () => {
  it.effect("runs a saved script with its arguments", () =>
    Effect.gen(function* () {
      const { executor, engine } = yield* setup;
      yield* save(executor, "body", "const n: number = args.n; return { n: n + 1 };");
      yield* save(executor, "arrow", "async ({ n }: { n: number }) => ({ n: n + 1 })");
      yield* save(
        executor,
        "declared",
        "async function main(input) { return { n: input.n + 1 }; }",
      );
      yield* save(executor, "exported", "export default async (input) => ({ n: input.n + 1 })");
      for (const name of ["body", "arrow", "declared", "exported"]) {
        const outcome = yield* engine.executeWithPause(
          `return await tools.scripts.${name}({ n: 1 });`,
        );
        expect(valueOf(outcome), name).toEqual({ ok: true, data: { n: 2 } });
      }
    }).pipe(Effect.scoped),
  );

  it.effect("treats argument values as data, never as code", () =>
    Effect.gen(function* () {
      const { executor, engine } = yield* setup;
      yield* save(executor, "echo", "return args.text; // ```");
      for (const text of [
        '"); throw 1; ("',
        "```js\nreturn 'fenced';\n```",
        "\\` ${1} \u2028",
        "</script>",
      ]) {
        const outcome = yield* engine.executeWithPause(
          `return await tools.scripts.echo({ text: ${JSON.stringify(text).replaceAll(
            "`",
            "\\u0060",
          )} });`,
        );
        expect(valueOf(outcome)).toEqual({ ok: true, data: text });
      }
    }).pipe(Effect.scoped),
  );

  it.effect("rejects arguments that do not match the input schema without running", () =>
    Effect.gen(function* () {
      const { executor, engine } = yield* setup;
      yield* save(executor, "typed", "emit('ran'); return args.n;", {
        type: "object",
        properties: { n: { type: "number" } },
        required: ["n"],
        additionalProperties: false,
      });
      for (const call of ["{ n: 'x' }", "{}", "", "{ n: 1, extra: true }", "[1]", "'x'"]) {
        const outcome = yield* engine.executeWithPause(
          `return await tools.scripts.typed(${call});`,
        );
        expect(valueOf(outcome), call).toMatchObject({
          ok: false,
          error: { code: "invalid_script_arguments" },
        });
        expect(outcome.status === "completed" && outcome.result.output, call).toBeUndefined();
      }
      expect(
        valueOf(yield* engine.executeWithPause("return await tools.scripts.typed({ n: 3 });")),
      ).toEqual({ ok: true, data: 3 });
    }).pipe(Effect.scoped),
  );

  it.effect("reports a missing script and a script that throws", () =>
    Effect.gen(function* () {
      const { executor, engine } = yield* setup;
      yield* save(executor, "broken", "throw new Error('no luck');");
      expect(
        valueOf(yield* engine.executeWithPause("return await tools.scripts.nope({});")),
      ).toMatchObject({ ok: false, error: { code: "script_not_found" } });
      expect(
        valueOf(yield* engine.executeWithPause("return await tools.scripts.broken({});")),
      ).toMatchObject({
        ok: false,
        error: { code: "script_failed", message: expect.stringContaining("no luck") },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("passes emitted output and logs through to the execution", () =>
    Effect.gen(function* () {
      const { executor, engine } = yield* setup;
      yield* save(executor, "noisy", "console.log('inner'); emit('from script'); return 1;");
      const outcome = yield* engine.executeWithPause(
        "await tools.scripts.noisy({}); console.log('outer'); emit('from caller');",
      );
      expect(outcome).toMatchObject({
        status: "completed",
        result: {
          logs: ["[log] inner", "[log] outer"],
          output: [{ content: { text: "from script" } }, { content: { text: "from caller" } }],
        },
      });
    }).pipe(Effect.scoped),
  );
});

describe("scripts calling scripts", () => {
  it.effect("allows composition but refuses cycles and deep nesting", () =>
    Effect.gen(function* () {
      const { executor, engine } = yield* setup;
      const call = (name: string) => `const r = await tools.scripts.${name}({}); return r;`;
      yield* save(executor, "leaf", "return 'leaf';");
      yield* save(executor, "parent", "return (await tools.scripts.leaf({})).data;");
      yield* save(executor, "self", call("self"));
      yield* save(executor, "ping", call("pong"));
      yield* save(executor, "pong", call("ping"));
      for (let i = 1; i <= 6; i++)
        yield* save(executor, `d${i}`, i === 6 ? "return 1;" : call(`d${i + 1}`));

      expect(
        valueOf(yield* engine.executeWithPause("return await tools.scripts.parent({});")),
      ).toEqual({
        ok: true,
        data: "leaf",
      });
      // Calling the same script twice in a row is not recursion.
      expect(
        valueOf(
          yield* engine.executeWithPause(
            "await tools.scripts.leaf({}); return await tools.scripts.leaf({});",
          ),
        ),
      ).toEqual({ ok: true, data: "leaf" });

      for (const name of ["self", "ping", "d1"]) {
        const value = valueOf(
          yield* engine.executeWithPause(`return await tools.scripts.${name}({});`),
        );
        expect(JSON.stringify(value), name).toContain("script_recursion");
      }
    }).pipe(Effect.scoped),
  );
});

describe("approvals inside a script", () => {
  it.effect("pauses for approval, then runs once accepted", () =>
    Effect.gen(function* () {
      const { executor, engine } = yield* setup;
      yield* save(executor, "guard", createPolicyScript);
      const paused = yield* engine.executeWithPause(
        `return await tools.scripts.guard({ pattern: "approved.*" });`,
      );
      expect(paused.status).toBe("paused");
      if (paused.status !== "paused") return;
      expect(String(paused.execution.elicitationContext.address)).toContain("policies.create");
      expect(yield* executor.policies.list()).toEqual([]);

      valueOf(yield* engine.resume(paused.execution.id, { action: "accept", content: {} }));
      expect((yield* executor.policies.list()).map((p) => p.pattern)).toEqual(["approved.*"]);

      // One approval covers one call: the next run asks again.
      const again = yield* engine.executeWithPause(
        `return await tools.scripts.guard({ pattern: "again.*" });`,
      );
      expect(again.status).toBe("paused");
    }).pipe(Effect.scoped),
  );

  it.effect("does nothing when declined, on the pausing and the inline path", () =>
    Effect.gen(function* () {
      const { executor, engine } = yield* setup;
      yield* save(executor, "guard", createPolicyScript);
      yield* save(executor, "outer", "return await tools.scripts.guard(args);");
      const code = `return await tools.scripts.outer({ pattern: "declined.*" });`;
      const paused = yield* engine.executeWithPause(code);
      expect(paused.status).toBe("paused");
      if (paused.status !== "paused") return;
      const declined = valueOf(yield* engine.resume(paused.execution.id, { action: "decline" }));
      expect(JSON.stringify(declined)).toContain("declined by the user");

      let asked = 0;
      yield* engine.execute(code, {
        onElicitation: () =>
          Effect.sync(() => {
            asked += 1;
            return { action: "decline" as const };
          }),
      });
      expect(asked).toBe(1);
      expect(yield* executor.policies.list()).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("stays blocked by a block policy", () =>
    Effect.gen(function* () {
      const { executor, engine } = yield* setup;
      yield* save(executor, "guard", createPolicyScript);
      yield* executor.policies.create({
        owner: "user",
        pattern: "executor.coreTools.policies.*",
        action: "block",
      });
      const outcome = yield* engine.executeWithPause(
        `return await tools.scripts.guard({ pattern: "x.*" });`,
        { autoApprove: true },
      );
      expect(valueOf(outcome)).toMatchObject({
        ok: true,
        data: { ok: false, error: { code: "tool_blocked" } },
      });
    }).pipe(Effect.scoped),
  );
});

describe("script discovery", () => {
  it.effect("finds scripts by search and describes their input", () =>
    Effect.gen(function* () {
      const { executor, engine } = yield* setup;
      yield* executor.scripts.create({
        name: ScriptName.make("weekly_digest"),
        description: "Summarize merged pull requests",
        code: "return 1;",
        inputSchema: {
          type: "object",
          properties: { repo: { type: "string" } },
          required: ["repo"],
        },
      });
      const found = valueOf(
        yield* engine.executeWithPause(
          `return [
            await tools.search({ query: "merged pull requests" }),
            await tools.search({ query: "", namespace: "scripts" }),
            await tools.describe.tool({ path: "scripts.weekly_digest" }),
            await tools.describe.tool({ path: "scripts.missing" }),
          ];`,
        ),
      );
      expect(found).toMatchObject([
        { items: [{ path: "scripts.weekly_digest", integration: "scripts" }] },
        { total: 1 },
        { name: "weekly_digest", inputTypeScript: expect.stringContaining("repo: string") },
        { error: { code: "tool_not_found" } },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("does not take over a connected integration's addresses", () =>
    Effect.gen(function* () {
      const { executor, engine } = yield* setup;
      yield* save(executor, "user", "return 'script';");
      const seen = valueOf(
        yield* engine.executeWithPause("return await tools.scripts.user.main.run({});"),
      );
      expect(seen).toMatchObject({ ok: false, error: { code: "tool_not_found" } });
      expect(yield* executor.tools.schema(ToolAddress.make("tools.scripts.user"))).toBe(null);
    }).pipe(Effect.scoped),
  );
});

describe("save-time checks", () => {
  it("accepts every form execute accepts and rejects code that does not parse", () => {
    expect(scriptCodeProblem("return args.n as number;")).toBe(null);
    expect(scriptCodeProblem("async (args) => args")).toBe(null);
    expect(scriptCodeProblem("const = 5;")).toEqual(expect.any(String));
    expect(scriptCodeProblem("if (args.x) {")).toEqual(expect.any(String));
  });

  it("requires a usable object schema", () => {
    expect(scriptInputSchemaProblem({ type: "object", properties: {} })).toBe(null);
    expect(scriptInputSchemaProblem({ type: "string" })).toContain('"object"');
    expect(scriptInputSchemaProblem({ type: "object", $ref: "#/$defs/missing" })).toEqual(
      expect.any(String),
    );
  });
});
