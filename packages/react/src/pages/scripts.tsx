import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import * as AsyncResult from "effect/unstable/reactivity/AsyncResult";

import { scriptsOptimisticAtom } from "../api/atoms";
import {
  CardStack,
  CardStackContent,
  CardStackEntry,
  CardStackEntryActions,
  CardStackEntryContent,
  CardStackEntryDescription,
  CardStackEntryTitle,
  CardStackHeader,
} from "../components/card-stack";
import { ErrorState } from "../components/error-state";
import { PageContainer, PageHeader } from "../components/page";
import { isAsyncResultLoading } from "../lib/async-result";
import { useExecutorDocumentTitle } from "../lib/document-title";
import { formatRelativeTime } from "../lib/relative-time";

const LoadingState = () => <p className="py-8 text-sm text-muted-foreground">Loading scripts…</p>;

export function ScriptsPage() {
  useExecutorDocumentTitle("Scripts");
  const scripts = useAtomValue(scriptsOptimisticAtom);
  const refresh = useAtomRefresh(scriptsOptimisticAtom);

  return (
    <PageContainer>
      <PageHeader
        title="Scripts"
        description="Code your agents saved to run again. Every tool a script calls still follows your policies and asks for approval."
      />
      {isAsyncResultLoading(scripts) ? (
        <LoadingState />
      ) : (
        AsyncResult.match(scripts, {
          onInitial: () => <LoadingState />,
          onFailure: () => <ErrorState message="Failed to load scripts" onRetry={refresh} />,
          onSuccess: ({ value }) =>
            value.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border px-6 py-16 text-center">
                <p className="text-sm text-muted-foreground">
                  No scripts yet. Ask an agent to save code it just ran as a script.
                </p>
              </div>
            ) : (
              <CardStack>
                <CardStackHeader>Saved scripts</CardStackHeader>
                <CardStackContent>
                  {value.map((script) => (
                    <CardStackEntry key={script.name} asChild>
                      <Link
                        to="/{-$orgSlug}/scripts/$scriptName"
                        params={{ scriptName: script.name }}
                      >
                        <CardStackEntryContent>
                          <CardStackEntryTitle className="font-mono">
                            {script.name}
                          </CardStackEntryTitle>
                          <CardStackEntryDescription>
                            {script.description}
                          </CardStackEntryDescription>
                        </CardStackEntryContent>
                        <CardStackEntryActions className="font-mono text-[11px] text-muted-foreground">
                          {formatRelativeTime(script.updatedAt)}
                        </CardStackEntryActions>
                      </Link>
                    </CardStackEntry>
                  ))}
                </CardStackContent>
              </CardStack>
            ),
        })
      )}
    </PageContainer>
  );
}
