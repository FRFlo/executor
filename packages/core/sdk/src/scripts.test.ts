import { describe, expect, it } from "@effect/vitest";
import { Effect, Predicate, Result } from "effect";
import { withQueryContext } from "@executor-js/fumadb/query";

import { collectTables, createExecutor } from "./executor";
import { ScriptName, Subject, Tenant, isScriptName } from "./ids";
import { createSqliteTestFumaDb } from "./sqlite-test-db";
import { makeTestExecutor } from "./testing";

// `executor.scripts` against the real SQLite bring-up the local, self-host and
// D1 hosts boot with.

const CODE = "return args.n + 1;";
const name = ScriptName.make("increment");

const input = {
  name,
  description: "Add one to n",
  code: CODE,
  inputSchema: { type: "object", properties: { n: { type: "number" } }, required: ["n"] },
};

describe("executor.scripts", () => {
  it.effect("stores a script and lists it without its source", () =>
    Effect.gen(function* () {
      const executor = yield* makeTestExecutor();
      const created = yield* executor.scripts.create(input);
      expect(created).toMatchObject({ ...input, owner: "user" });
      expect(yield* executor.scripts.get("increment")).toEqual(created);

      const [summary] = yield* executor.scripts.list();
      expect(summary).toMatchObject({ name, description: "Add one to n" });
      expect(summary).not.toHaveProperty("code");
    }),
  );

  it.effect("refuses to create over an existing name", () =>
    Effect.gen(function* () {
      const executor = yield* makeTestExecutor();
      yield* executor.scripts.create(input);
      const again = yield* Effect.result(executor.scripts.create({ ...input, code: "return 0;" }));
      expect(
        Result.isFailure(again) && Predicate.isTagged(again.failure, "ScriptAlreadyExistsError"),
      ).toBe(true);
      expect((yield* executor.scripts.get("increment")).code).toBe(CODE);
    }),
  );

  it.effect("updates only the fields it is given", () =>
    Effect.gen(function* () {
      const executor = yield* makeTestExecutor();
      yield* executor.scripts.create(input);
      const updated = yield* executor.scripts.update({ name, code: "return args.n + 2;" });
      expect(updated).toMatchObject({ ...input, code: "return args.n + 2;" });
      const cleared = yield* executor.scripts.update({ name, inputSchema: null });
      expect(cleared.inputSchema).toBe(null);
      expect(cleared.code).toBe("return args.n + 2;");
    }),
  );

  it.effect("reports a missing script on get, update and remove", () =>
    Effect.gen(function* () {
      const executor = yield* makeTestExecutor();
      yield* executor.scripts.create(input);
      yield* executor.scripts.remove({ name });
      for (const attempt of [
        executor.scripts.get(name),
        executor.scripts.update({ name, code: CODE }),
        executor.scripts.remove({ name }),
      ]) {
        const result = yield* Effect.result<unknown, unknown, never>(attempt);
        expect(
          Result.isFailure(result) && Predicate.isTagged(result.failure, "ScriptNotFoundError"),
        ).toBe(true);
      }
    }),
  );

  it("accepts only names that can be written after tools.scripts.", () => {
    expect(["a", "open_issues", "_x9"].every(isScriptName)).toBe(true);
    expect(["", "9a", "a-b", "a.b", "a b", "then", "x".repeat(65)].some(isScriptName)).toBe(false);
  });
});

describe("script ownership", () => {
  it.effect("keeps each subject's scripts to themselves, across executor restarts", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => createSqliteTestFumaDb({ tables: collectTables() })),
      (db) =>
        Effect.gen(function* () {
          const executorFor = (tenant: string, subject: string) =>
            createExecutor({
              tenant: Tenant.make(tenant),
              subject: Subject.make(subject),
              db: { db: db.db },
              plugins: [],
              onElicitation: "accept-all",
            });
          const mine = yield* executorFor("t1", "user_a");
          const theirs = yield* executorFor("t1", "user_b");
          const elsewhere = yield* executorFor("t2", "user_a");
          yield* mine.scripts.create(input);

          for (const other of [theirs, elsewhere]) {
            expect(yield* other.scripts.list()).toEqual([]);
            expect(Result.isFailure(yield* Effect.result(other.scripts.get(name)))).toBe(true);
            expect(Result.isFailure(yield* Effect.result(other.scripts.remove({ name })))).toBe(
              true,
            );
            // The same name is free for another owner.
            yield* other.scripts.create({ ...input, code: "return 'other';" });
            yield* other.scripts.update({ name, description: "changed" });
          }

          const reopened = yield* executorFor("t1", "user_a");
          expect(yield* reopened.scripts.get(name)).toMatchObject(input);
        }),
      (db) => Effect.promise(() => db.close()),
    ),
  );

  it.effect("applies the owner policy at the table", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => createSqliteTestFumaDb({ tables: collectTables() })),
      (db) =>
        Effect.promise(async () => {
          const as = (subject: string) => withQueryContext(db.db, { tenant: "t1", subject });
          await as("user_a").create("script", {
            tenant: "t1",
            owner: "user",
            subject: "user_a",
            name: "mine",
            description: "",
            input_schema: null,
            code: CODE,
            created_at: new Date(),
            updated_at: new Date(),
          });
          expect(await as("user_a").findMany("script", {})).toHaveLength(1);
          expect(await as("user_b").findMany("script", {})).toHaveLength(0);
        }),
      (db) => Effect.promise(() => db.close()),
    ),
  );
});
