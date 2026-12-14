"use client";

/**
 * The held banner as drawn: the title, why the site is held, what waits, and
 * what the banner says of adopting, in danger red with the words always
 * beside the colour.
 *
 * Its own module, fetched by `HeldBanner` only once the server says the site
 * is held: the shell every page shares keeps the question (`useHeldSite`)
 * and not the answer's words, which most sites never need.
 *
 * @module components/features/environments/HeldBannerView
 */

import type React from "react";

import { OctagonAlert } from "@admin/components/icons";

import { heldBannerModel, type HeldBannerModel } from "./held-banner-model";
import type { HeldWords } from "./held-words";
import type { HeldAnswer } from "./useHeldSite";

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

/** What `HeldBanner` hands the fetched banner. */
export interface HeldBannerBodyProps {
  /** The server's answer, already known to say the site is held. */
  answer: HeldAnswer;
  /** Offered to a person who may adopt: the adopt action. */
  action?: React.ReactNode;
}

/**
 * The banner for a held answer: nothing where the answer can't be read, as
 * `heldBannerModel` decides, rather than a wrong banner.
 */
export function HeldBannerBody({
  answer,
  action,
}: HeldBannerBodyProps): React.JSX.Element | null {
  const model = heldBannerModel(answer);
  if (model === null) return null;
  return <HeldBannerView model={model} action={action} />;
}
