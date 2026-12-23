/**
 * The file whose code defined a plugin: read from the stack when
 * `definePlugin` is called, and carried on the definition, so a claim to be a
 * package of Nextly's own can be held to the package that made it
 * (`plugin-label`).
 *
 * Kept under a symbol of this module's own, as an enumerable property, so a
 * spread copy of a definition (a rename, a plugin's own wrapper, core's plain
 * copies) carries it, and no other code can set it: a definition made any
 * other way has none.
 *
 * @module plugins/defined-in
 */
import { fileURLToPath } from "node:url";

/** Where a definition keeps the file that defined it. */
const DEFINED_IN: unique symbol = Symbol("nextly.plugin.definedIn");

/**
 * The file of the code that called `called`, or undefined where it cannot be
 * read: stack traces turned off, an engine without V8's call sites, or a
 * frame that names no file. Never throws, and leaves `Error.prepareStackTrace`
 * as it found it, whatever it was.
 */
export function callerFileOf(
  called: (...args: never[]) => unknown
): string | undefined {
  const capture = (Error as { captureStackTrace?: unknown }).captureStackTrace;
  if (typeof capture !== "function") return undefined;
  // Read and put back as a value, never called here: whatever another module
  // set, or nothing.
  const original: unknown = Reflect.get(Error, "prepareStackTrace");
  let file: string | undefined;
  try {
    // V8 hands the call sites to `prepareStackTrace` once `stack` is read;
    // the first is the caller of `called`, since `called`'s frame and those
    // above it are left out.
    const read = (_error: Error, sites: NodeJS.CallSite[]): string => {
      const name = sites[0]?.getFileName();
      file = typeof name === "string" && name !== "" ? name : undefined;
      return "";
    };
    Reflect.set(Error, "prepareStackTrace", read);
    const holder: { stack?: unknown } = {};
    (capture as (target: object, omit: unknown) => void)(holder, called);
    void holder.stack;
  } catch {
    // An engine or a frozen `Error` that refuses: no call site.
    file = undefined;
  } finally {
    try {
      Reflect.set(Error, "prepareStackTrace", original);
    } catch {
      // Nothing to restore where it could not be replaced.
    }
  }
  if (file === undefined) return undefined;
  if (!file.startsWith("file:")) return file;
  try {
    return fileURLToPath(file);
  } catch {
    return undefined;
  }
}

/** `definition` with `file` recorded as where it was defined, unless it already names one. */
export function withDefinedIn<T extends object>(
  definition: T,
  file: string | undefined
): T {
  // A definition already defined somewhere keeps that origin: a rename calls
  // `definePlugin` again from core's own module.
  if (definedIn(definition) !== undefined || file === undefined) {
    return definition;
  }
  return { ...definition, [DEFINED_IN]: file };
}

/** The file whose code defined `definition`, or undefined where none was read. */
export function definedIn(definition: object | undefined): string | undefined {
  const file: unknown =
    definition === undefined ? undefined : Reflect.get(definition, DEFINED_IN);
  return typeof file === "string" ? file : undefined;
}
