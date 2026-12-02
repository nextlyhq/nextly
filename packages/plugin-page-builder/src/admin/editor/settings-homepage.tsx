"use client";

/**
 * Site settings' "Homepage": the page visitors see at `/`, chosen among the
 * site's published pages, set the moment it is chosen, as every Site setting
 * is. Read-only where the site's code serves `/`.
 *
 * Writes the same value as "Set as homepage…" in the Pages panel and the
 * Pages list, through the same route, so the three never disagree.
 *
 * @module admin/editor/settings-homepage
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
  toast,
} from "@nextlyhq/ui";
import { useEffect, useId, useState, type JSX } from "react";

import {
  HOME_IN_CODE_LABEL,
  HOME_PAGE_CHOSEN,
  HOMEPAGE_SETTING_HELP,
  HOMEPAGE_SETTING_LABEL,
} from "../../home-page/words";
import { PAGE_BUILDER_PLUGIN_NAME } from "../../library-contract";
import {
  pagesSearchPath,
  PAGES_SEARCH_LIMIT_MAX,
  type PageItem,
  type PagesSearchResponse,
} from "../../pages-search-contract";
import { useHomePage, useSetHomePage } from "../home-page-client";

/** A page the select offers: one published page of the Pages collection. */
interface Choice {
  readonly id: string;
  readonly title: string;
}

/** The setting, as the Site tab draws it. */
export function HomepageSetting(): JSX.Element | null {
  const id = useId();
  const home = useHomePage();
  const [saving, setSaving] = useState(false);
  const setHomePage = useSetHomePage(error =>
    toast.error(error.message || "Couldn't set the homepage.")
  );
  const choices = usePublishedPages(
    home.state === "ready" ? home.page?.collection : undefined
  );
  if (home.state === "loading") return null;
  if (home.state === "failed") {
    return (
      <section
        aria-label={HOMEPAGE_SETTING_LABEL}
        className="space-y-1 text-sm"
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
  return (
    <section aria-labelledby={`${id}-label`} className="space-y-1.5">
      <Label id={`${id}-label`} htmlFor={id} className="text-sm font-semibold">
        {HOMEPAGE_SETTING_LABEL}
      </Label>
      {home.mode === "code" ? (
        <p id={id} className="text-sm text-muted-foreground">
          {HOME_IN_CODE_LABEL}
        </p>
      ) : (
        <Select
          {...(current === null ? {} : { value: current.id })}
          disabled={saving}
          onValueChange={next => {
            setSaving(true);
            // Undefined is a refusal, which the hook reports as it fails.
            void setHomePage(next)
              .then(chosen => {
                if (chosen !== undefined) toast.success(HOME_PAGE_CHOSEN);
              })
              .finally(() => setSaving(false));
          }}
        >
          <SelectTrigger
            id={id}
            className="h-9"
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
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        {HOMEPAGE_SETTING_HELP}
      </p>
    </section>
  );
}

/**
 * The site's published pages, read once: every page of the pages search,
 * each continued from where the last ended (`meta.nextBefore`), the plugin's
 * own Pages first, kept to the Pages collection and to pages published now,
 * the only ones that can be the homepage. The choices grow as each page of
 * the search arrives, so a large site's first pages are offered at once.
 */
function usePublishedPages(pages: string | undefined): readonly Choice[] {
  const [choices, setChoices] = useState<readonly Choice[]>([]);
  useEffect(() => {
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
 * of the Pages collection on each: the homepage's collection where one is
 * set, else the first one the search lists, which is the plugin's own.
 * Stops where the search ends, where an answer is not one, or once aborted.
 */
async function readEveryPublishedPage(
  pages: string | undefined,
  signal: AbortSignal,
  found: (choices: readonly Choice[]) => void
): Promise<void> {
  let collection = pages;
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
    const items: readonly PageItem[] = body.items;
    collection ??= items[0]?.collection;
    found(
      items
        .filter(
          item => item.collection === collection && item.status === "published"
        )
        .map(item => ({ id: item.id, title: item.title }))
    );
    const next = body.meta?.nextBefore;
    before = typeof next === "string" && next !== "" ? next : undefined;
  } while (before !== undefined);
}
