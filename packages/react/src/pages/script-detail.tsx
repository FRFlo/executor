import { useAtomMount, useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/unstable/reactivity/AsyncResult";
import * as Exit from "effect/Exit";
import { toast } from "sonner";

import { removeScriptOptimistic, scriptAtom, scriptsOptimisticAtom } from "../api/atoms";
import { scriptWriteKeys } from "../api/reactivity-keys";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../components/alert-dialog";
import { Button } from "../components/button";
import { CodeBlock } from "../components/code-block";
import { ErrorState } from "../components/error-state";
import { PageContainer, PageHeader } from "../components/page";
import { isAsyncResultLoading } from "../lib/async-result";
import { useExecutorDocumentTitle } from "../lib/document-title";

const LoadingState = () => <p className="text-sm text-muted-foreground">Loading script…</p>;

export function ScriptDetailPage(props: { readonly scriptName: string }) {
  const { scriptName } = props;
  useExecutorDocumentTitle(scriptName);
  const script = useAtomValue(scriptAtom(scriptName));
  const refresh = useAtomRefresh(scriptAtom(scriptName));
  // Mounted so the deleted row is already gone when the list renders.
  useAtomMount(scriptsOptimisticAtom);
  const doRemove = useAtomSet(removeScriptOptimistic, { mode: "promiseExit" });
  const navigate = useNavigate();

  const handleRemove = async () => {
    const exit = await doRemove({ params: { scriptName }, reactivityKeys: scriptWriteKeys });
    if (Exit.isFailure(exit)) {
      toast.error("Couldn't delete the script. Try again.");
      return;
    }
    await navigate({ to: "/{-$orgSlug}/scripts" });
  };

  return (
    <PageContainer>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="-ml-3 mb-4 text-muted-foreground"
        onClick={() => void navigate({ to: "/{-$orgSlug}/scripts" })}
      >
        Scripts
      </Button>
      <PageHeader
        title={scriptName}
        description={AsyncResult.isSuccess(script) ? script.value.description : undefined}
        actions={
          AsyncResult.isSuccess(script) ? (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button type="button" variant="outline" size="sm">
                  Delete
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent size="sm">
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete {scriptName}?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This removes the script for good. Agents and scripts that call it will fail.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction variant="destructive" onClick={() => void handleRemove()}>
                    Delete Script
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : undefined
        }
      />
      {isAsyncResultLoading(script) ? (
        <LoadingState />
      ) : (
        AsyncResult.match(script, {
          onInitial: () => <LoadingState />,
          onFailure: () => (
            <ErrorState
              message="Couldn't load this script. It may have been deleted."
              onRetry={refresh}
            />
          ),
          onSuccess: ({ value }) => (
            <div className="flex flex-col gap-6">
              <CodeBlock title="Code" lang="typescript" code={value.code} />
              {value.inputSchema === null ? (
                <p className="text-sm text-muted-foreground">
                  No input schema. Arguments are passed to the script unchecked.
                </p>
              ) : (
                <CodeBlock
                  title="Input schema"
                  lang="json"
                  code={JSON.stringify(value.inputSchema, null, 2)}
                />
              )}
            </div>
          ),
        })
      )}
    </PageContainer>
  );
}
