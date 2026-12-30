/**
 * Whether a program is installed, read from PATH alone.
 *
 * @module utils/on-path
 */
import { existsSync } from "node:fs";
import path from "node:path";

/** The variable `name` in `env`, whose names Windows writes in any case (`Path`). */
function variable(
  env: Readonly<Record<string, string | undefined>>,
  name: string
): string | undefined {
  if (process.platform !== "win32") return env[name];
  const key = Object.keys(env).find(each => each.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

/** Whether a program by this name is on the PATH of `env`, without running it. */
export function onPath(
  name: string,
  env: Readonly<Record<string, string | undefined>>
): boolean {
  const extensions =
    process.platform === "win32"
      ? (variable(env, "PATHEXT") ?? ".EXE;.CMD;.BAT").split(";")
      : [""];
  return (variable(env, "PATH") ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .some(dir =>
      extensions.some(extension => existsSync(path.join(dir, name + extension)))
    );
}
