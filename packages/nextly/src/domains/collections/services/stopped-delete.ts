/**
 * What a collection delete that stopped part-way left, collection by collection.
 *
 * Two stops leave something done. MySQL commits each table drop as it runs, so a delete that fails
 * before its collections leave the list can have taken what they held: each is still listed, and
 * deleting it again finishes. And where the Builder's writer runs each collection's drop file, one
 * that fails comes after all of them left the list: those whose file ran are deleted, and the rest
 * still have a table, which the files finish.
 *
 * @module domains/collections/services/stopped-delete
 */
import { NextlyError } from "../../../errors/nextly-error";

/** A collection of a stopped delete that is not deleted whole, and what to do about it. */
export interface LeftByStop {
  slug: string;
  outcome: "unfinished" | "incomplete";
  code: string;
  message: string;
}

/** A delete whose collections are all off the list, stopped at the drop file of one of them. */
export interface StoppedDelete {
  /** Those whose drop file did not run to its end, in the order they were to go. */
  left: LeftByStop[];
  /** The whole of it as one failure, for a delete that answers with an error. */
  refusal: NextlyError;
}

/**
 * The stop of a delete at the drop file of `slugs[at]`. The files before it ran; it and those after
 * it are kept for `nextly migrate`, which asks for consent before it deletes their data.
 */
export function stoppedAtDropFile(stop: {
  error: unknown;
  /** The collections deleted together, in the order their files run. */
  slugs: readonly string[];
  at: number;
  /** The file of `slugs[at]` whose failed attempt `nextly migrate` refuses on, where it does. */
  resolveFirst: string | undefined;
}): StoppedDelete {
  const { error, slugs, at, resolveFirst } = stop;
  const code = NextlyError.is(error)
    ? String(error.code)
    : "NEXTLY_MIGRATION_APPLY_FAILED";
  const stopped = slugs[at];
  // A drop file that ran in part can run again from its start: its table goes in the last
  // statement, and what goes before that is dropped only where it still stands.
  const again = `\`nextly migrate:resolve --failed-cleanup ${resolveFirst ?? ""}\``;
  const left = slugs.slice(at).map((slug): LeftByStop => {
    const message =
      resolveFirst === undefined
        ? `"${slug}" is deleted, but its table is still there. Run \`nextly migrate\` to finish. It asks before it deletes the data.`
        : slug === stopped
          ? `"${slug}" is deleted, but its migration stopped and may have run only in part. Run ${again} and then \`nextly migrate\` to finish. It asks before it deletes the data.`
          : `"${slug}" is deleted, but its table is still there. Once "${stopped}" is settled, \`nextly migrate\` finishes this one too.`;
    return { slug, outcome: "unfinished", code, message };
  });
  const whole = slugs.slice(0, at).map(slug => `"${slug}"`);
  return {
    left,
    refusal: new NextlyError({
      code,
      ...(NextlyError.is(error) ? { statusCode: error.statusCode } : {}),
      publicMessage: [
        ...(whole.length === 0
          ? []
          : [
              `${whole.join(", ")} ${whole.length === 1 ? "is" : "are"} deleted.`,
            ]),
        ...left.map(({ message }) => message),
      ].join(" "),
      logMessage: `Collection delete stopped at the drop file of ${stopped}: ${error instanceof Error ? error.message : String(error)}`,
      logContext: {
        reason: "collection-delete-stopped-at-drop-file",
        deleted: slugs.slice(0, at),
        unfinished: slugs.slice(at),
        ...(resolveFirst === undefined ? {} : { resolveFirst }),
      },
      ...(error instanceof Error ? { cause: error } : {}),
    }),
  };
}

/**
 * What a bulk delete answers for each of `slugs` where `error` says that part of what they held may
 * be gone while they are all still listed (`collectionDeleteFailure`), or undefined for any other
 * failure, which concerns the delete whole.
 */
export function leftIncomplete(
  error: unknown,
  slugs: readonly string[]
): LeftByStop[] | undefined {
  if (
    !NextlyError.is(error) ||
    (error.logContext as { partial?: unknown } | undefined)?.partial !== true
  ) {
    return undefined;
  }
  const code = String(error.code);
  return slugs.map(slug => ({
    slug,
    outcome: "incomplete",
    code,
    message: `"${slug}" is still in the list, but part of its content may be gone. Delete it again to finish.`,
  }));
}

/**
 * The files whose failed attempt refuses a run, as the check that refused names them, or undefined
 * where `refusal` is not that check's (`refuseUnresolvedAttempts`, which a save's check wraps).
 */
export function attemptedFilesOf(refusal: unknown): string[] | undefined {
  for (
    let error = refusal;
    NextlyError.is(error);
    error = (error as { cause?: unknown }).cause
  ) {
    const { attempts } = (error.logContext ?? {}) as { attempts?: unknown };
    if (!Array.isArray(attempts)) continue;
    return attempts.flatMap((attempt: unknown) => {
      const { filename } = (attempt ?? {}) as { filename?: unknown };
      return typeof filename === "string" ? [filename] : [];
    });
  }
  return undefined;
}
