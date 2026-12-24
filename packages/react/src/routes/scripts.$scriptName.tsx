import { createFileRoute } from "@tanstack/react-router";

import { ScriptsRoute } from "./scripts-route";

export const Route = createFileRoute("/{-$orgSlug}/scripts/$scriptName")({
  component: ScriptDetailRouteComponent,
});

function ScriptDetailRouteComponent() {
  const { scriptName } = Route.useParams();
  return <ScriptsRoute scriptName={scriptName} />;
}
