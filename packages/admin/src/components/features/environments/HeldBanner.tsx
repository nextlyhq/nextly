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
 * Only the question is in the shell every page shares (`useHeldSite`). The
 * banner itself, its words and the reading of the answer
 * (`HeldBannerView.tsx`) are fetched once the server says the site is held,
 * since most sites never are. A fetch that fails is said in the console and
 * tried again the next time the answer is counted, each minute, as an answer
 * that could not be read draws no banner until it can.
 *
 * @module components/features/environments/HeldBanner
 */

import type React from "react";
import { useEffect, useState, type ComponentType } from "react";

import { retryableModule } from "@admin/lib/retryable-module";

import type { HeldBannerBodyProps } from "./HeldBannerView";
import { useHeldSite } from "./useHeldSite";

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
  const { data, dataUpdatedAt } = useHeldSite(asked);
  const held = data !== null && data !== undefined;
  // A component held in state, so its setter takes it through a function.
  const [Body, setBody] = useState<ComponentType<HeldBannerBodyProps> | null>(
    () => heldBannerBody.loaded()
  );

  // `dataUpdatedAt` moves with each count of the answer, so a fetch that
  // failed is made again then; once the code has arrived nothing is fetched.
  useEffect(() => {
    if (!held || Body !== null) return;
    let live = true;
    heldBannerBody.load().then(
      loaded => {
        if (live) setBody(() => loaded);
      },
      (error: unknown) => {
        console.error(
          "[admin] The held banner's code could not be loaded:",
          error
        );
      }
    );
    return () => {
      live = false;
    };
  }, [held, dataUpdatedAt, Body]);

  if (!held || Body === null) return null;
  return <Body answer={data} action={action} />;
}
