"use client";

/**
 * The held banner: across the whole window, above the rail and the top bar,
 * on every page, for every signed-in person, while the site is held. It says
 * that nothing is sent, why the site is held (the stamp and the deploy), what
 * waits, and, for a person who may not adopt the database, whom to ask.
 *
 * Danger red, the admin's one red for held, with the words always beside the
 * colour. A person who may adopt is offered it in the banner's action place
 * (`action`), which adopting fills.
 *
 * @module components/features/environments/HeldBanner
 */

import type React from "react";

import { OctagonAlert } from "@admin/components/icons";

import type { HeldWords } from "./held-words";
import { useHeldSite, type HeldBannerModel } from "./useHeldSite";

/** A sentence, with each setting or command it names shown as code. */
function Words({ words }: { words: HeldWords }): React.JSX.Element {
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

/** The banner as drawn from its model: the part a test renders directly. */
export function HeldBannerView({
  model,
  action,
}: {
  model: HeldBannerModel;
  /** Offered to a person who may adopt: the adopt action. */
  action?: React.ReactNode;
}): React.JSX.Element {
  const offered = model.mayAdopt && action !== undefined ? action : null;
  return (
    <div
      data-held-banner=""
      className="relative z-[8] flex flex-none items-start gap-3 border-b border-danger-border bg-danger-surface px-4 py-3 text-sm text-foreground lg:px-5"
    >
      <OctagonAlert
        aria-hidden="true"
        focusable="false"
        className="mt-0.5 size-[18px] flex-none text-danger-text"
      />
      <div className="grid min-w-0 flex-1 gap-[3px]">
        {/* The warning is the alert; what waits changes as it is counted
            again, so it is announced politely, on its own, without
            repeating the warning. */}
        <div role="alert" className="grid gap-[3px]">
          <div className="font-semibold tracking-[-0.01em]">{model.title}</div>
          <div>
            <Words words={model.sentence} />
          </div>
        </div>
        <div role="status" className="text-[13px] text-muted-foreground">
          {model.waiting}
        </div>
        {model.notes.map(note => (
          <div key={note} className="text-[13px] text-muted-foreground">
            {note}
          </div>
        ))}
      </div>
      {offered !== null && (
        <div className="flex flex-none flex-wrap items-center gap-2">
          {offered}
        </div>
      )}
    </div>
  );
}

/**
 * The held banner for the signed-in person: nothing while the site is not
 * held, or while that is not yet known. Asked only once `asked` says the
 * session is confirmed: the answer is the signed-in person's.
 */
export function HeldBanner({
  action,
  asked = true,
}: {
  action?: React.ReactNode;
  asked?: boolean;
}): React.JSX.Element | null {
  const { data } = useHeldSite(asked);
  if (!data) return null;
  return <HeldBannerView model={data} action={action} />;
}
