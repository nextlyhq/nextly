/**
 * A sentence the environments' screens say, with each setting or command it
 * names (`NEXTLY_ENV=staging`, `next dev`) shown as code: the held banner,
 * the environment mark's details and Settings › Environments draw their
 * sentences with it.
 *
 * @module components/features/environments/Words
 */

import type React from "react";

import type { HeldWords } from "./held-words";

/** A sentence, with each setting or command it names shown as code. */
export function Words({ words }: { words: HeldWords }): React.JSX.Element {
  return (
    <>
      {words.map((part, index) =>
        typeof part === "string" ? (
          part
        ) : (
          // The parts never reorder, so their place is their key.
          <code key={index} className="font-mono text-[0.92em]">
            {part.code}
          </code>
        )
      )}
    </>
  );
}
