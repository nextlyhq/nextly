/**
 * The file whose code defined a plugin: read from the stack when
 * `definePlugin` is called, and carried on the definition, so a claim to be a
 * package of Nextly's own can be held to the package that made it
 * (`plugin-label`).
 *
 * Every definition `definePlugin` makes is marked, with the file it read, or
 * with null where it read none (stack traces off), so a definition built any
 * other way is told apart: it carries no mark at all.
 *
 * Kept under a symbol from the global registry (`Symbol.for`), as an
 * enumerable property, so a spread copy of a definition (a rename, a plugin's
 * own wrapper, core's plain copies) carries it, and every copy of this module
 * reads the same mark: Next.js and Turbopack can evaluate core once per server
 * module graph, so the config's `definePlugin` may mark a definition in one
 * copy while the email check reads it in another. A symbol of one copy's own
 * would leave a first-party plugin unverified there.
 *
 * What it guards against is a claim made by accident or naively: a plugin
 * that names itself after a package it is not, or skips `definePlugin`. It
 * is not proof against code that sets out to forge it:
 * code running in the same process can name the registered symbol, or lift
 * it from any definition, and set a mark of its own.
 */
import { fileURLToPath } from "node:url";

/** Where a definition keeps the file that defined it. */
const DEFINED_IN: unique symbol = Symbol.for(
  "@nextlyhq/nextly.plugin.definedIn"
);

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

/**
 * `definition` marked as made by `definePlugin`, with `file` as where it was
 * defined, or null where no file was read; one already marked keeps its mark.
 */
export function withDefinedIn<T extends object>(
  definition: T,
  file: string | undefined
): T {
  // A definition already marked keeps that origin: a rename calls
  // `definePlugin` again from core's own module.
  if (definedIn(definition) !== undefined) return definition;
  return { ...definition, [DEFINED_IN]: file ?? null };
}

/**
 * Where `definition` was defined: the file `definePlugin` read, null where
 * `definePlugin` made it but read no file, or undefined for a definition
 * `definePlugin` never made (or none given).
 */
export function definedIn(
  definition: object | undefined
): string | null | undefined {
  const mark: unknown =
    definition === undefined ? undefined : Reflect.get(definition, DEFINED_IN);
  if (mark === null) return null;
  return typeof mark === "string" ? mark : undefined;
}
