/** Saved scripts are called as `tools.scripts.<name>(args)`. */
export const SCRIPTS_NAMESPACE = "scripts";

export const scriptPath = (name: string): string => `${SCRIPTS_NAMESPACE}.${name}`;

/**
 * The script a tool path addresses, or undefined when it is not a script path.
 * Exactly two segments: a connected integration that happens to be called
 * `scripts` has four, so its tools stay reachable.
 */
export const scriptNameFromPath = (path: string): string | undefined => {
  const [namespace, name, ...rest] = path.split(".");
  return namespace === SCRIPTS_NAMESPACE && name && rest.length === 0 ? name : undefined;
};
