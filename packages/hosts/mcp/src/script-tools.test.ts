import { describe, expect, it } from "@effect/vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ClientCapabilities } from "@modelcontextprotocol/sdk/types.js";
import { Effect } from "effect";

import { createExecutionEngine } from "@executor-js/execution";
import { makeQuickJsExecutor } from "@executor-js/runtime-quickjs";
import { createExecutor } from "@executor-js/sdk";
import { makeTestConfig } from "@executor-js/sdk/testing";

import { createExecutorMcpServer, type ExecutorMcpServerConfig } from "./tool-server";

// The script tools over a real MCP client, store, engine and sandbox.

const withClient = (
  body: (client: Client, policies: () => Promise<readonly string[]>) => Promise<void>,
  options: {
    readonly config?: Partial<ExecutorMcpServerConfig>;
    readonly capabilities?: ClientCapabilities;
    readonly prepare?: (client: Client) => void;
  } = {},
) =>
  Effect.gen(function* () {
    const executor = yield* createExecutor(makeTestConfig({ coreTools: {} }));
    const engine = createExecutionEngine({ executor, codeExecutor: makeQuickJsExecutor() });
    yield* Effect.addFinalizer(() =>
      engine.shutdown.pipe(Effect.andThen(executor.close()), Effect.ignore),
    );
    const server = yield* createExecutorMcpServer({
      engine,
      scripts: executor.scripts,
      tools: executor.tools,
      connections: executor.connections,
      integrations: executor.integrations,
      ...options.config,
    } as ExecutorMcpServerConfig);
    const client = new Client(
      { name: "script-tools-test", version: "1.0.0" },
      { capabilities: options.capabilities ?? {} },
    );
    options.prepare?.(client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    yield* Effect.promise(() => server.connect(serverTransport));
    yield* Effect.promise(() => client.connect(clientTransport));
    yield* Effect.addFinalizer(() => Effect.promise(() => client.close()));
    yield* Effect.promise(() =>
      body(client, () =>
        Effect.runPromise(
          executor.policies.list().pipe(Effect.map((all) => all.map((policy) => policy.pattern))),
        ),
      ),
    );
  }).pipe(Effect.scoped);

const call = (client: Client, name: string, args: Record<string, unknown> = {}) =>
  client.callTool({ name, arguments: args });

const adder = {
  name: "add",
  description: "Add two numbers",
  code: "async ({ a, b }: { a: number; b: number }) => ({ sum: a + b })",
  inputSchema: {
    type: "object",
    properties: { a: { type: "number" }, b: { type: "number" } },
    required: ["a", "b"],
  },
};

const guarded = {
  name: "guard",
  description: "Block a tool pattern",
  code: `const r = await tools.executor.coreTools.policies.create({
    owner: "user", pattern: args.pattern, action: "block",
  });
  if (!r.ok) throw new Error(r.error.message);
  return "created";`,
};

describe("script tools", () => {
  it.effect("creates, lists, shows, runs, edits and deletes a script", () =>
    withClient(async (client) => {
      expect((await call(client, "create-script", adder)).structuredContent).toMatchObject({
        status: "saved",
        name: "add",
      });
      expect((await call(client, "list-scripts")).structuredContent).toMatchObject({
        scripts: [{ name: "add", description: "Add two numbers" }],
      });
      expect((await call(client, "show-script", { name: "add" })).structuredContent).toMatchObject(
        adder,
      );
      expect(
        (await call(client, "run-script", { name: "add", args: { a: 2, b: 3 } })).structuredContent,
      ).toMatchObject({ status: "completed", result: { sum: 5 } });

      await call(client, "edit-script", { name: "add", code: "return args.a * args.b;" });
      expect((await call(client, "show-script", { name: "add" })).structuredContent).toMatchObject({
        description: "Add two numbers",
        inputSchema: adder.inputSchema,
      });
      expect(
        (await call(client, "run-script", { name: "add", args: { a: 2, b: 3 } })).structuredContent,
      ).toMatchObject({ result: 6 });

      await call(client, "delete-script", { name: "add" });
      expect((await call(client, "list-scripts")).structuredContent).toEqual({ scripts: [] });
    }),
  );

  it.effect("reports missing scripts, bad arguments and unusable input as errors", () =>
    withClient(async (client) => {
      await call(client, "create-script", adder);
      for (const tool of ["show-script", "edit-script", "delete-script"]) {
        const missing = await call(client, tool, { name: "nope" });
        expect(missing.isError, tool).toBe(true);
        expect(missing.structuredContent, tool).toMatchObject({ error: "script_not_found" });
      }
      const text = async (args: Record<string, unknown>) => {
        const result = await call(client, "run-script", args);
        expect(result.isError).toBe(true);
        return JSON.stringify(result.content);
      };
      expect(await text({ name: "nope" })).toContain("script_not_found");
      expect(await text({ name: "add", args: { a: 2 } })).toContain("invalid_script_arguments");

      const rejected = [
        [adder, "script_exists"],
        [{ ...adder, name: "bad", code: "const = 1;" }, "invalid_script"],
        [{ ...adder, name: "bad", inputSchema: { type: "string" } }, "invalid_script"],
        [{ ...adder, name: "then" }, "invalid_script"],
      ] as const;
      for (const [input, error] of rejected) {
        expect((await call(client, "create-script", input)).structuredContent).toMatchObject({
          error,
        });
      }
      expect((await call(client, "create-script", { ...adder, name: "a.b" })).isError).toBe(true);
      expect((await call(client, "list-scripts")).structuredContent).toMatchObject({
        scripts: [{ name: "add" }],
      });
    }),
  );

  it.effect("pauses run-script for approval and finishes through resume", () =>
    withClient(async (client, policies) => {
      await call(client, "create-script", guarded);
      const run = () => call(client, "run-script", { name: "guard", args: { pattern: "s.*" } });

      const first = (await run()).structuredContent as { status: string; executionId: string };
      expect(first.status).toBe("waiting_for_interaction");
      expect(await policies()).toEqual([]);
      const declined = await call(client, "resume", {
        executionId: first.executionId,
        action: "decline",
      });
      expect(declined.isError).toBe(true);
      expect(await policies()).toEqual([]);

      const second = (await run()).structuredContent as { status: string; executionId: string };
      expect(second.status).toBe("waiting_for_interaction");
      const accepted = await call(client, "resume", {
        executionId: second.executionId,
        action: "accept",
      });
      expect(accepted.structuredContent).toMatchObject({ status: "completed", result: "created" });
      expect(await policies()).toEqual(["s.*"]);
    }),
  );

  it.effect("serves no script tools in passthrough mode or without a store", () =>
    Effect.gen(function* () {
      const withoutScripts = async (client: Client) => {
        const names = (await client.listTools()).tools.map((tool) => tool.name);
        expect(names.filter((name) => name.includes("script"))).toEqual([]);
        const index = await call(client, "skills");
        expect(JSON.stringify(index.content)).not.toContain("`scripts`");
      };
      yield* withClient(withoutScripts, { config: { mode: "passthrough" } });
      yield* withClient(withoutScripts, { config: { scripts: undefined } });
    }),
  );
});
