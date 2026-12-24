import { createFileRoute, useParams } from "@tanstack/react-router";

import { ScriptsRoute } from "./scripts-route";

export const Route = createFileRoute("/{-$orgSlug}/scripts")({
  component: ScriptsRouteComponent,
});

function ScriptsRouteComponent() {
  // Serves the child URL too, like `artifacts.tsx`: this renders no <Outlet/>.
  const { scriptName } = useParams({ strict: false }) as { scriptName?: string };
  return <ScriptsRoute scriptName={scriptName} />;
}
