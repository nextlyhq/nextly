"use client";

/**
 * The homepage on the admin's Pages list: a "Homepage" badge on its row, and
 * "Set as homepage…" on every row, so an author who works in the list rather
 * than the builder can set it too.
 *
 * Both read the one homepage read every surface shares
 * (`home-page-client`), so the badge moves the moment a set is made from
 * anywhere.
 *
 * @module admin/home-page-list
 */
import { readPluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { Badge, Button, toast } from "@nextlyhq/ui";
import { useEffect, useState, type JSX } from "react";

import {
  HOME_PAGE_CANDIDATE_PARAM,
  HOME_PAGE_ROUTE_PATH,
  type HomePageRead,
  type HomePageSummary,
} from "../home-page/contract";
import {
  HOME_IN_CODE_REFUSAL,
  HOME_PAGE_CHOSEN,
  HOME_PAGE_NOT_PUBLISHED,
  HOME_PAGE_UNCHANGED,
  HOMEPAGE_BADGE,
  SET_HOMEPAGE_ACTION,
  setHomepageText,
  setHomepageTitle,
} from "../home-page/words";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";

import { homePageIdOf, useHomePage, useSetHomePage } from "./home-page-client";

/**
 * What {@link HomepageBadgeCell} receives, as a declared column's cell: the
 * row as the list read it. Exported so an app's generated component map,
 * which holds the registered cell, can name its props.
 *
 * @experimental New public surface: its shape may change before it is marked
 * stable.
 */
export interface HomepageBadgeCellProps {
  readonly row: Readonly<Record<string, unknown>>;
}

/** The "Homepage" badge on the homepage's row, and nothing on any other. */
export function HomepageBadgeCell({
  row,
}: HomepageBadgeCellProps): JSX.Element | null {
  const home = useHomePage();
  if (homePageIdOf(home) !== String(row.id)) return null;
  return <Badge variant="outline">{HOMEPAGE_BADGE}</Badge>;
}

/**
 * What {@link SetHomepageRowAction} receives, as a declared row action's
 * component. Exported so an app's generated component map, which holds the
 * registered action, can name its props.
 *
 * @experimental New public surface: its shape may change before it is marked
 * stable.
 */
export interface SetHomepageRowActionProps {
  readonly rows: readonly {
    readonly collection: string;
    readonly id: string;
  }[];
  readonly onClose: () => void;
}

/**
 * "Set as homepage…" on a row: the question, naming the page and the
 * homepage it replaces, or why the page can't be set (not published, already
 * the homepage, a site whose code serves `/`).
 */
export function SetHomepageRowAction({
  rows,
  onClose,
}: SetHomepageRowActionProps): JSX.Element {
  const id = rows[0]?.id;
  const asked = useCandidate(id);
  const [busy, setBusy] = useState(false);
  const setHomePage = useSetHomePage(error =>
    toast.error(error.message || "Couldn't set it.")
  );
  if (asked === "loading") {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }
  const reason = reasonOf(asked);
  if (reason !== null || asked === "failed" || asked.candidate == null) {
    return (
      <div className="grid gap-4">
        <p className="text-sm">
          {reason ?? "Couldn't read this page. Try again."}
        </p>
        <div className="flex justify-end">
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    );
  }
  const candidate = asked.candidate;
  return (
    <div className="grid gap-4">
      <div className="grid gap-1">
        <p className="text-sm font-medium">
          {setHomepageTitle(candidate.title.trim() || "Untitled")}
        </p>
        <p className="text-sm text-muted-foreground">
          {setHomepageText(asked.page?.title.trim() || null)}
        </p>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            // Undefined is a refusal, which the hook reports as it fails;
            // the dialog stays open to try again or close.
            void setHomePage(candidate.id).then(chosen => {
              if (chosen === undefined) {
                setBusy(false);
                return;
              }
              toast.success(HOME_PAGE_CHOSEN);
              onClose();
            });
          }}
        >
          {SET_HOMEPAGE_ACTION}
        </Button>
      </div>
    </div>
  );
}

/** Why the page asked about can't be set, or null where it can. */
function reasonOf(asked: HomePageRead | "failed"): string | null {
  if (asked === "failed") return null;
  if (asked.mode === "code") return HOME_IN_CODE_REFUSAL;
  const candidate: HomePageSummary | null | undefined = asked.candidate;
  if (candidate == null) return null;
  if (asked.page?.id === candidate.id) return HOME_PAGE_UNCHANGED;
  if (candidate.status !== "published") return HOME_PAGE_NOT_PUBLISHED;
  return null;
}

/** The homepage read with the row's page asked about, once it answers. */
function useCandidate(
  id: string | undefined
): HomePageRead | "loading" | "failed" {
  const [answer, setAnswer] = useState<HomePageRead | "loading" | "failed">(
    "loading"
  );
  useEffect(() => {
    if (id === undefined) {
      setAnswer("failed");
      return;
    }
    const controller = new AbortController();
    readPluginRoute<HomePageRead>({
      plugin: PAGE_BUILDER_PLUGIN_NAME,
      path: `${HOME_PAGE_ROUTE_PATH}?${HOME_PAGE_CANDIDATE_PARAM}=${encodeURIComponent(id)}`,
      signal: controller.signal,
    })
      .then(body => {
        if (!controller.signal.aborted) setAnswer(body ?? "failed");
      })
      .catch(() => {
        if (!controller.signal.aborted) setAnswer("failed");
      });
    return () => controller.abort();
  }, [id]);
  return answer;
}
