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
 * Mounted under the environment's strip by the strip's own lazily loaded
 * view (`EnvironmentMarkView`), so the shell every page shares holds one
 * mount for the strip and the banner, and only the question (`useHeldRoute`).
 * The banner itself, its words and the reading of the answer
 * (`HeldBannerView.tsx`) are fetched once the server says the site is held,
 * since most sites never are. A fetch that fails is said in the console and
 * tried again the next time the answer is counted, each minute
 * (`LoadedWithAnswer`); until it arrives no banner is drawn.
 *
 * @module components/features/environments/HeldBanner
 */

import type React from "react";

import { retryableModule } from "@admin/lib/retryable-module";

import { isRecord } from "../dashboard/answer-guards";

import { LoadedWithAnswer } from "./LoadedWithAnswer";
import { type HeldAnswer, useHeldRoute } from "./useHeldSite";

/** The server's answer where it says the site is held, or null. */
function heldAnswer(answer: unknown): HeldAnswer | null {
  return isRecord(answer) && answer.held === true
    ? (answer as HeldAnswer)
    : null;
}

/** The banner's own code, fetched once the site is held. */
const heldBannerBody = retryableModule(() =>
  import("./HeldBannerView").then(m => m.HeldBannerBody)
);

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
  const { data, dataUpdatedAt } = useHeldRoute(asked, heldAnswer);
  if (data === null || data === undefined) return null;
  return (
    <LoadedWithAnswer
      module={heldBannerBody}
      what="The held banner's code"
      countedAt={dataUpdatedAt}
    >
      {Body => <Body answer={data} action={action} />}
    </LoadedWithAnswer>
  );
}
