// Cross-target: saved scripts, end to end.
//
// An agent saves code it wants to reuse, another session of the same account
// finds it and runs it with arguments, a gated tool inside it still waits for a
// person, and the console shows and deletes the same script.
import { randomBytes } from "node:crypto";

import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { composePluginApi } from "@executor-js/api/server";

import { scenario } from "../src/scenario";
import { Api, Browser, Mcp, Target } from "../src/services";
import { visit } from "../src/surfaces/browser";

const api = composePluginApi([] as const);

const structuredOf = (result: { readonly raw: unknown }): Record<string, unknown> =>
  (result.raw as { structuredContent?: Record<string, unknown> }).structuredContent ?? {};

scenario(
  "Scripts · an agent saves a script, reuses it from another session, and approvals still apply",
  { timeout: 180_000 },
  Effect.gen(function* () {
    const target = yield* Target;
    const mcp = yield* Mcp;
    const browser = yield* Browser;
    const identity = yield* target.newIdentity();
    const client = yield* (yield* Api).client(api, identity);

    // Self-host shares one workspace across scenarios.
    const suffix = randomBytes(4).toString("hex");
    const name = `block_pattern_${suffix}`;
    const pattern = `script-e2e-${suffix}.*`;
    const description = `Block a tool pattern for run ${suffix}`;

    const blocked = client.policies
      .list()
      .pipe(Effect.map((all) => all.filter((policy) => policy.pattern === pattern)));

    yield* Effect.gen(function* () {
      const author = mcp.session(identity);
      const created = yield* author.call("create-script", {
        name,
        description,
        // `policies.create` asks for approval by itself, so no integration or
        // policy has to be set up. The pattern matches no real tool.
        code: `async ({ pattern, dryRun }) => {
          if (dryRun) return { wouldBlock: pattern };
          const result = await tools.executor.coreTools.policies.create({
            owner: "user", pattern, action: "block",
          });
          if (!result.ok) throw new Error(result.error.message);
          return { blocked: pattern };
        }`,
        inputSchema: {
          type: "object",
          properties: { pattern: { type: "string" }, dryRun: { type: "boolean" } },
          required: ["pattern"],
        },
      });
      expect(created.ok, `the script is saved: ${created.text}`).toBe(true);

      // A separate MCP session: only the store connects the two.
      const session = mcp.session(identity);
      const listed = yield* session.call("list-scripts");
      expect(listed.text, "another session finds the script").toContain(description);

      const dryRun = yield* session.call("run-script", { name, args: { pattern, dryRun: true } });
      expect(structuredOf(dryRun).result, "the arguments reach the script").toEqual({
        wouldBlock: pattern,
      });

      const fromCode = yield* session.call("execute", {
        code: `return await tools.scripts.${name}({ pattern: "from-code", dryRun: true });`,
      });
      expect(structuredOf(fromCode).result, "execute code calls it like a tool").toEqual({
        ok: true,
        data: { wouldBlock: "from-code" },
      });

      const invalid = yield* session.call("run-script", { name, args: { pattern: 1 } });
      expect(invalid.ok, "arguments that break the schema are refused").toBe(false);
      expect(invalid.text).toContain("invalid_script_arguments");

      const paused = yield* session.call("run-script", { name, args: { pattern } });
      expect(structuredOf(paused).status, "the gated tool waits for a person").toBe(
        "waiting_for_interaction",
      );
      expect(yield* blocked, "nothing runs before the approval").toHaveLength(0);

      const approved = yield* session.approvePaused(paused.text);
      expect(structuredOf(approved).result, "approval lets the script finish").toEqual({
        blocked: pattern,
      });
      expect(yield* blocked, "the approved call took effect once").toHaveLength(1);

      yield* browser.session(identity, async ({ page, step }) => {
        await step("Open the saved script from the Scripts page", async () => {
          await visit(page, "/scripts");
          await page.getByRole("link", { name: new RegExp(name) }).click();
          await page.getByRole("heading", { name }).waitFor();
          await page.getByText(description).waitFor();
          await page.getByText("wouldBlock").first().waitFor();
        });
        await step("Delete the script", async () => {
          await page.getByRole("button", { name: "Delete", exact: true }).click();
          await page.getByRole("button", { name: "Delete Script" }).click();
          await page.getByRole("heading", { name: "Scripts", exact: true }).waitFor();
          await page.getByText(description).waitFor({ state: "detached" });
        });
      });

      const gone = yield* session.call("run-script", { name, args: { pattern } });
      expect(gone.ok, "the agent can no longer run a deleted script").toBe(false);
      expect(gone.text).toContain("script_not_found");
    }).pipe(
      Effect.ensuring(
        Effect.all(
          [
            client.scripts.remove({ params: { scriptName: name } }).pipe(Effect.ignore),
            blocked.pipe(
              Effect.flatMap((policies) =>
                Effect.forEach(policies, (policy) =>
                  client.policies.remove({
                    params: { policyId: policy.id },
                    payload: { owner: "user" },
                  }),
                ),
              ),
              Effect.ignore,
            ),
          ],
          { discard: true },
        ),
      ),
    );
  }),
);
