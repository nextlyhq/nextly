/**
 * The text of a Markdown file that a flag names (`--body-file spring.md`). What it holds is saved in
 * an entry and may be sent to a site, so it is read only where it is what the flag says: a text file
 * of the project's own.
 *
 * A path is judged by where it really leads, links followed and names spelled as the file system
 * has them. Refused are a place outside the project; a name that starts with a dot anywhere on the
 * way (`.env`, `.git`, `.npmrc`) and `node_modules`; any other kind of file than Markdown or plain
 * text, so no key, no database and no settings file; what is no regular file; one over the size; and
 * one that isn't UTF-8. The size is asked before anything is read, and that the file opened is the
 * one that was judged. A hard link is a file's own name, so one to a file elsewhere can't be told.
 *
 * @module cli/render/markdown-file
 * @experimental
 */
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
  type Stats,
} from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";

/** The endings of the files that are read. */
const ENDINGS: ReadonlySet<string> = new Set([
  ".md",
  ".markdown",
  ".mdx",
  ".txt",
]);

/** The most bytes one may have: what a whole input may, which no entry's content comes near. */
const MOST_BYTES = 1_000_000;

/** What the file says, or why it isn't read, as a fragment that follows its path. */
type MarkdownFile = { readonly text: string } | { readonly problem: string };

/** Whether `file`, a real path, is a file of the project in `root`, a real path too. */
function placeProblem(root: string, file: string): string | undefined {
  const inside = relative(root, file);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
    return "leads outside the project";
  }
  const steps = inside.split(sep);
  if (
    steps.some(
      step => step.startsWith(".") || step.toLowerCase() === "node_modules"
    )
  ) {
    return "is in a folder or has a name that isn't read, such as one that starts with a dot";
  }
  return ENDINGS.has(extname(file).toLowerCase())
    ? undefined
    : `is no Markdown or text file (${[...ENDINGS].join(", ")})`;
}

/** The bytes of the open file `fd`, read no further than they may be. */
function bytesOf(fd: number): Buffer | undefined {
  // One byte more than may be, so that a file that grew, or tells no size, is found out.
  const bytes = Buffer.alloc(MOST_BYTES + 1);
  let length = 0;
  while (length < bytes.length) {
    const read = readSync(fd, bytes, length, bytes.length - length, null);
    if (read === 0) break;
    length += read;
  }
  return length > MOST_BYTES ? undefined : bytes.subarray(0, length);
}

/**
 * Whether `file`, a real path, still leads to the file that was opened by it: a folder on the way
 * may have been put in another's place after the path was judged.
 */
function isStillThere(file: string, opened: Stats): boolean {
  const now = statSync(file);
  return (
    realpathSync.native(file) === file &&
    now.ino === opened.ino &&
    now.dev === opened.dev
  );
}

const TOO_LARGE = `is larger than ${MOST_BYTES.toLocaleString("en-US")} bytes`;

/** Reads the file `given` names, from the folder the command runs in, for the project in `project`. */
export function readMarkdownFile(given: string, project: string): MarkdownFile {
  let fd: number | undefined;
  try {
    const file = realpathSync.native(resolve(given));
    const problem = placeProblem(realpathSync.native(project), file);
    if (problem !== undefined) return { problem };
    // Without waiting on a pipe or a device, and following no link put there since; Windows has
    // neither flag, and takes none for one.
    fd = openSync(
      file,
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW
    );
    const found = fstatSync(fd);
    if (!isStillThere(file, found)) {
      return { problem: "was put in another's place as it was opened" };
    }
    if (!found.isFile()) return { problem: "is no file" };
    if (found.size > MOST_BYTES) return { problem: TOO_LARGE };
    const bytes = bytesOf(fd);
    if (bytes === undefined) return { problem: TOO_LARGE };
    try {
      // The mark some editors start a file with is left out.
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
    } catch {
      return { problem: "isn't written in UTF-8" };
    }
  } catch (error) {
    return {
      problem:
        (error as { code?: unknown }).code === "ENOENT"
          ? "doesn't exist"
          : "can't be read",
    };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
