import { ScriptDetailPage } from "../pages/script-detail";
import { ScriptsPage } from "../pages/scripts";

/** Both script routes render this, for the reason given in `artifacts-route.tsx`. */
export function ScriptsRoute(props: { readonly scriptName?: string | undefined }) {
  if (props.scriptName === undefined) return <ScriptsPage />;
  return <ScriptDetailPage scriptName={props.scriptName} />;
}
