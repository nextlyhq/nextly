"use client";

/**
 * The environment mark, on every page, for every signed-in person: the strip
 * across the top of the window on local, staging and any held site, with the
 * held banner under it (`place="strip"`, in the layout), and the calm "Live"
 * label at the left of the top bar on production (`place="bar"`). Read from the held route's
 * answer (`useHeldRoute`), the one the held banner reads too.
 *
 * Only the question is in the shell every page shares. The mark as drawn
 * (`EnvironmentMarkView.tsx`) is fetched once the answer has come, as the
 * held banner's view is; every site draws a mark of some kind, so it is
 * fetched for any answer. A fetch that fails is said in the console and
 * tried again the next time the answer is counted, each minute; until it
 * arrives no mark is drawn.
 *
 * The bar's label stands before everything else in the bar, so until it is
 * drawn its room is held, as wide as this person last saw it in this browser
 * (none where they last saw none), and the bar does not move when it arrives.
 *
 * @module components/features/environments/EnvironmentMark
 */

import type React from "react";

import { recallLayout } from "@admin/lib/device-memory/device-memory";
import { retryableModule } from "@admin/lib/retryable-module";

import { isRecord } from "../dashboard/answer-guards";

import { LoadedWithAnswer } from "./LoadedWithAnswer";
import { BAR_LABEL_PART, useHeldRoute } from "./useHeldSite";

/**
 * The room held for a label this person never saw in this browser: as wide as
 * "Live" alone on a production build, and none on a development server, which
 * is local.
 */
const firstGuessPx = () => (process.env.NODE_ENV === "production" ? 61 : 0);

/** The mark's own code, fetched once there is an answer to draw. */
const markView = retryableModule(() => import("./EnvironmentMarkView"));

/**
 * The mark for its place: the strip on local and staging and any held site,
 * the bar's label on production and where the site has no environment, and
 * nothing while the answer is not yet known. Asked only once `asked` says
 * the session is confirmed: the answer is the signed-in person's. The bar's
 * label is drawn with `asked` false, so it never asks on its own and reads
 * the answer the strip and the banner ask for.
 */
export function EnvironmentMark({
  place,
  asked = true,
}: {
  place: "strip" | "bar";
  asked?: boolean;
}): React.JSX.Element | null {
  const { data, dataUpdatedAt, isError } = useHeldRoute(asked);
  const width =
    place === "bar" &&
    !isError &&
    (recallLayout(BAR_LABEL_PART) ?? firstGuessPx());
  const room = width ? <span style={{ minWidth: width }} /> : null;
  if (!isRecord(data)) return room;
  return (
    <LoadedWithAnswer
      module={markView}
      what="The environment mark's code"
      countedAt={dataUpdatedAt}
      waiting={room}
    >
      {view => <view.EnvironmentMarkView place={place} answer={data} />}
    </LoadedWithAnswer>
  );
}

/**
 * The environment's calm "Live" label, and its details, for a top bar: the
 * admin's own, and the bar a full-window view draws in its place while it
 * hides the admin's (a document view, the page builder's editor). The same
 * mark as the admin's top bar shows, from the same answer, which it never
 * asks for itself: the strip asks on every page. Draws nothing on local and
 * staging, where the strip above the window carries the environment.
 *
 * @experimental
 */
export function EnvironmentBarMark(): React.JSX.Element | null {
  return <EnvironmentMark place="bar" asked={false} />;
}
