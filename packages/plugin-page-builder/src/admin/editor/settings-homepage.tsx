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
import { setHomePage, useHomePage } from "../home-page-client";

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
            setHomePage(next)
              .then(() => toast.success(HOME_PAGE_CHOSEN))
              .catch((error: unknown) =>
                toast.error(
                  error instanceof Error
                    ? error.message
                    : "Couldn't set the homepage."
                )
              )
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
 * The site's published pages, read once: the largest page of the pages
 * search, the plugin's own Pages first, kept to the Pages collection and to
 * pages published now, the only ones that can be the homepage.
 */
function usePublishedPages(pages: string | undefined): readonly Choice[] {
  const [choices, setChoices] = useState<readonly Choice[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    readPluginRoute<PagesSearchResponse>({
      plugin: PAGE_BUILDER_PLUGIN_NAME,
      path: pagesSearchPath({
        q: "",
        limit: PAGES_SEARCH_LIMIT_MAX,
        order: "collection",
      }),
      signal: controller.signal,
    })
      .then(body => {
        if (controller.signal.aborted || !Array.isArray(body?.items)) return;
        const items: readonly PageItem[] = body.items;
        // The Pages collection: the homepage's where one is set, else the
        // first one the search lists, which is the plugin's own.
        const collection = pages ?? items[0]?.collection;
        setChoices(
          items
            .filter(
              item =>
                item.collection === collection && item.status === "published"
            )
            .map(item => ({ id: item.id, title: item.title }))
        );
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [pages]);
  return choices;
}
