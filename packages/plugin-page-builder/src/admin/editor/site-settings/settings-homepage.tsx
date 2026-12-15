"use client";

/**
 * Settings' "Homepage", on the General tab: the page visitors see at `/`,
 * chosen among the site's published pages and saved with the tab's Save.
 * Read-only where the site's code serves `/`.
 *
 * General saves it through the same route as "Set as homepage…" in the Pages
 * panel and the Pages list, so the three never disagree.
 *
 * @module admin/editor/site-settings/settings-homepage
 */
import { readPluginRoute } from "@nextlyhq/plugin-sdk/admin";
import {
  Button,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import { useEffect, useId, useState, type JSX } from "react";

import {
  HOME_IN_CODE_LABEL,
  HOMEPAGE_SETTING_HELP,
  HOMEPAGE_SETTING_LABEL,
} from "../../../home-page/words";
import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
import {
  pagesSearchPath,
  PAGES_SEARCH_LIMIT_MAX,
  type PageItem,
  type PagesSearchResponse,
} from "../../../pages-search-contract";
import { useHomePage } from "../../home-page-client";

/** A page the select offers: one published page of the Pages collection. */
interface Choice {
  readonly id: string;
  readonly title: string;
}

/** The homepage chosen in General and not saved yet, and how to change it. */
export interface HomepageDraft {
  /** The page chosen, by id, or undefined while the saved one stands. */
  readonly value: string | undefined;
  readonly onChange: (id: string) => void;
  /** While General saves, the choice waits. */
  readonly disabled: boolean;
}

/**
 * The setting, as Settings' General tab draws it: the page chosen is a draft
 * of the tab's, saved with its Save.
 */
export function HomepageSetting({
  draft,
}: {
  draft: HomepageDraft;
}): JSX.Element | null {
  const id = useId();
  const home = useHomePage();
  const choices = usePublishedPages(
    home.state === "ready" ? home.pages : undefined
  );
  if (home.state === "loading") return null;
  if (home.state === "failed") {
    return (
      <section
        aria-label={HOMEPAGE_SETTING_LABEL}
        className="nx-pb-site-homepage__line"
      >
        <p>Couldn&rsquo;t load the homepage.</p>
        <Button type="button" size="sm" variant="outline" onClick={home.retry}>
          Retry
        </Button>
      </section>
    );
  }
  const current = home.page;
  // The homepage stays among the choices whatever the read of published
  // pages holds, so the select always shows what is set.
  const options: readonly Choice[] =
    current === null || choices.some(choice => choice.id === current.id)
      ? choices
      : [{ id: current.id, title: current.title }, ...choices];
  const shown = draft.value ?? current?.id;
  return (
    <section aria-labelledby={`${id}-label`} className="nx-pb-site-homepage">
      <Label
        id={`${id}-label`}
        htmlFor={id}
        className="nx-pb-site-homepage__label"
      >
        {HOMEPAGE_SETTING_LABEL}
      </Label>
      {home.mode === "code" ? (
        <p id={id} className="nx-pb-setting__note">
          {HOME_IN_CODE_LABEL}
        </p>
      ) : (
        <Select
          // Always controlled: an empty value shows the placeholder, so a
          // discarded choice never stays on screen.
          value={shown ?? ""}
          disabled={draft.disabled}
          onValueChange={draft.onChange}
        >
          <SelectTrigger
            id={id}
            className="nx-pb-site-homepage__trigger"
            aria-describedby={`${id}-help`}
          >
            <SelectValue placeholder="Choose a page" />
          </SelectTrigger>
          <SelectContent>
            {options.map(choice => (
              <SelectItem key={choice.id} value={choice.id}>
                {choice.title.trim() === "" ? "Untitled" : choice.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <p id={`${id}-help`} className="nx-pb-setting__note">
        {HOMEPAGE_SETTING_HELP}
      </p>
    </section>
  );
}

/**
 * The site's published pages, read once the homepage read names the Pages
 * collection (`pages`): every page of the pages search, each continued from
 * where the last ended (`meta.nextBefore`), kept to that collection and to
 * pages published now, the only ones that can be the homepage. The choices
 * grow as each page of the search arrives, so a large site's first pages
 * are offered at once.
 */
function usePublishedPages(pages: string | undefined): readonly Choice[] {
  const [choices, setChoices] = useState<readonly Choice[]>([]);
  useEffect(() => {
    if (pages === undefined) return;
    const controller = new AbortController();
    setChoices([]);
    void readEveryPublishedPage(pages, controller.signal, found =>
      setChoices(held => [...held, ...found])
    ).catch(() => undefined);
    return () => controller.abort();
  }, [pages]);
  return choices;
}

/**
 * Read every page of the pages search, handing `found` the published pages
 * of the Pages collection `pages` on each. Stops where the search ends,
 * where an answer is not one, or once aborted.
 */
async function readEveryPublishedPage(
  pages: string,
  signal: AbortSignal,
  found: (choices: readonly Choice[]) => void
): Promise<void> {
  let before: string | undefined;
  do {
    const body = await readPluginRoute<PagesSearchResponse>({
      plugin: PAGE_BUILDER_PLUGIN_NAME,
      path: pagesSearchPath({
        q: "",
        limit: PAGES_SEARCH_LIMIT_MAX,
        order: "collection",
        ...(before === undefined ? {} : { before }),
      }),
      signal,
    });
    if (signal.aborted || !Array.isArray(body?.items)) return;
    found(publishedChoices(body.items, pages));
    before = continuedFrom(body.meta?.nextBefore);
  } while (before !== undefined);
}

/** The published pages of `pages` among `items`, as the select offers them. */
function publishedChoices(
  items: readonly PageItem[],
  pages: string
): readonly Choice[] {
  return items
    .filter(item => item.collection === pages && item.status === "published")
    .map(item => ({ id: item.id, title: item.title }));
}

/** Where the search continues from, or undefined where it ends. */
function continuedFrom(next: unknown): string | undefined {
  return typeof next === "string" && next !== "" ? next : undefined;
}
