import { HttpApiBuilder } from "effect/unstable/httpapi";
import { Effect } from "effect";
import type { ScriptSummary } from "@executor-js/sdk";

import { ExecutorApi } from "../api";
import { ExecutorService } from "../services";
import { capture } from "@executor-js/api";

const summaryToResponse = (script: ScriptSummary) => ({
  name: script.name,
  owner: script.owner,
  description: script.description,
  createdAt: script.createdAt.getTime(),
  updatedAt: script.updatedAt.getTime(),
});

export const ScriptsHandlers = HttpApiBuilder.group(ExecutorApi, "scripts", (handlers) =>
  handlers
    .handle("list", () =>
      capture(
        Effect.gen(function* () {
          const executor = yield* ExecutorService;
          return (yield* executor.scripts.list()).map(summaryToResponse);
        }),
      ),
    )
    .handle("get", ({ params: path }) =>
      capture(
        Effect.gen(function* () {
          const executor = yield* ExecutorService;
          const script = yield* executor.scripts.get(path.scriptName);
          return {
            ...summaryToResponse(script),
            code: script.code,
            inputSchema: script.inputSchema,
          };
        }),
      ),
    )
    .handle("remove", ({ params: path }) =>
      capture(
        Effect.gen(function* () {
          const executor = yield* ExecutorService;
          yield* executor.scripts.remove({ name: path.scriptName });
          return { removed: true };
        }),
      ),
    ),
);
