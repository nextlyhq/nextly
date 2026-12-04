"use client";

/**
 * What the publish question is made of, shared by the question asked before
 * a page goes live (`publish-offer`) and the part of "Choose what to
 * publish…" that asks it for chosen languages (`publish-offer-section`): the
 * readiness request, the publish of the parts chosen, the report of those
 * left unpublished, and the list of parts the author chooses from.
 *
 * @module admin/publish-offer-parts
 */
import { writePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { Checkbox, toast } from "@nextlyhq/ui";
import { Component, PanelRight } from "lucide-react";
import { useId, type JSX } from "react";

import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import {
  MAX_PUBLISHED_DEPENDENCIES,
  PUBLISH_DEPENDENCIES_ROUTE_PATH,
  PUBLISH_READINESS_ROUTE_PATH,
  type PublishDependenciesRequest,
  type PublishDependenciesResult,
  type PublishReadinessRequest,
  type PublishReadinessResponse,
  type PublishReadinessStoredRequest,
  type UnpublishedDependency,
} from "../publish-readiness-contract";

/** What is being published, in the words the dialog uses for it. */
export type PublishSubject = "page" | "component" | "header & footer";

/**
 * The readiness answer, thrown when it could not be had: a request that
 * failed, or an answer without its list, which is not one to act on.
 */
export async function requestReadiness(
  request: PublishReadinessRequest | PublishReadinessStoredRequest
): Promise<PublishReadinessResponse> {
  const answer = await writePluginRoute<PublishReadinessResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: PUBLISH_READINESS_ROUTE_PATH,
    body: request,
  });
  if (!Array.isArray(answer?.dependencies)) {
    throw new Error("The answer named no parts.");
  }
  return answer;
}

/**
 * The readiness answer, or null when it could not be had. A failed check is
 * not a reason to stop a publish: the after-publish notice still reports a
 * page that went live without its parts.
 */
export async function askReadiness(
  request: PublishReadinessRequest | PublishReadinessStoredRequest
): Promise<PublishReadinessResponse | null> {
  try {
    return await requestReadiness(request);
  } catch {
    return null;
  }
}

/**
 * Publish the chosen documents, as the author. A request that fails outright
 * refuses the publish: the author asked for the page and its parts together,
 * and putting the page live alone would not be what they chose.
 */
export async function publishChosen(
  dependencies: readonly UnpublishedDependency[],
  signal?: AbortSignal
): Promise<PublishDependenciesResult> {
  const published: PublishDependenciesResult["published"][number][] = [];
  const refused: PublishDependenciesResult["refused"][number][] = [];
  // In batches the route accepts, in order, so each still goes live after
  // the parts it places.
  for (let at = 0; at < dependencies.length; at += MAX_PUBLISHED_DEPENDENCIES) {
    // Called off between batches: one already sent stays published, and
    // none after it is sent.
    if (signal?.aborted === true) {
      throw new DOMException("The publish was called off.", "AbortError");
    }
    const batch = dependencies.slice(at, at + MAX_PUBLISHED_DEPENDENCIES);
    let answer: { item: PublishDependenciesResult } | undefined;
    try {
      answer = await writePluginRoute<{ item: PublishDependenciesResult }>({
        plugin: PAGE_BUILDER_PLUGIN_NAME,
        path: PUBLISH_DEPENDENCIES_ROUTE_PATH,
        body: {
          dependencies: batch.map(({ kind, id }) => ({ kind, id })),
        } satisfies PublishDependenciesRequest,
      });
    } catch (error) {
      const why =
        error instanceof Error ? error.message : "the request failed.";
      throw new Error(
        published.length === 0
          ? `Nothing was published: ${why} Try again, or publish the page only.`
          : `${String(published.length)} were published and the rest weren't: ${why} Try again to publish the rest, or publish the page only.`,
        { cause: error }
      );
    }
    published.push(...(answer?.item.published ?? []));
    refused.push(...(answer?.item.refused ?? []));
  }
  return { published, refused };
}

/** Say which documents the author asked for stayed unpublished, and why. */
export function reportLeftUnpublished(
  result: PublishDependenciesResult,
  readiness: PublishReadinessResponse,
  subject: PublishSubject
): void {
  if (result.refused.length === 0) return;
  const named = new Map(
    readiness.dependencies.map(entry => [`${entry.kind}:${entry.id}`, entry])
  );
  const lines = result.refused.map(refusal => {
    const entry = named.get(`${refusal.kind}:${refusal.id}`);
    return `${entry === undefined ? "One" : nameOf(entry)}: ${refusal.reason}`;
  });
  toast.warning(
    result.refused.length === 1
      ? `1 wasn't published with this ${subject}`
      : `${String(result.refused.length)} weren't published with this ${subject}`,
    { description: lines.join(" "), duration: 10_000 }
  );
}

/** A dependency as the dialog names it. */
function nameOf(entry: UnpublishedDependency): string {
  if (entry.title !== null) return entry.title;
  return entry.kind === "layout"
    ? "A header & footer you can't view"
    : "A component you can't view";
}

/** Why an entry will not be published from here, or null when it may. */
function withheldBecause(entry: UnpublishedDependency): string | null {
  if (entry.mayPublish) return null;
  if (entry.title === null) return "You can't view it";
  return entry.kind === "layout"
    ? "You can't publish headers & footers"
    : "You can't publish components";
}

/**
 * What a readiness answer withholds: how many components, and whether the
 * Layout. Every heading that names them reads it here.
 */
export function withheldParts(readiness: PublishReadinessResponse): {
  readonly components: number;
  readonly layout: boolean;
} {
  return {
    components: readiness.dependencies.filter(
      entry => entry.kind === "component"
    ).length,
    layout: readiness.dependencies.some(entry => entry.kind === "layout"),
  };
}

/** What visitors will see meanwhile. */
export function consequenceFor(
  readiness: PublishReadinessResponse,
  subject: PublishSubject
): string {
  const layout = readiness.dependencies.some(entry => entry.kind === "layout");
  const components = readiness.dependencies.some(
    entry => entry.kind === "component" && entry.newSettings !== true
  );
  const newSettings = readiness.dependencies.some(
    entry => entry.kind === "component" && entry.newSettings === true
  );
  const parts = [
    components
      ? `Visitors see nothing where an unpublished component sits until it's published.`
      : null,
    newSettings
      ? `Visitors see a component without its new setting until it's published, and publishing it publishes its other unpublished changes too.`
      : null,
    layout
      ? `Until its header & footer is published, the ${subject} is shown inside the site's default header & footer.`
      : null,
    readiness.missing > 0
      ? `${
          readiness.missing === 1
            ? "A component it places no longer exists"
            : `${String(readiness.missing)} components it places no longer exist`
        }, so nothing shows there.`
      : null,
  ];
  return parts.filter(part => part !== null).join(" ");
}

/** A dependency's key, as the lists and the choice name it. */
export function keyOf(entry: UnpublishedDependency): string {
  return `${entry.kind}:${entry.id}`;
}

/**
 * Dependencies in the order a page places them. The server lists them
 * deepest first, the order they are published in: reversed, with a Layout,
 * which wraps the page, last.
 */
export function listedOrder(
  publishOrder: readonly UnpublishedDependency[]
): UnpublishedDependency[] {
  return [
    ...publishOrder.filter(entry => entry.kind === "component").reverse(),
    ...publishOrder.filter(entry => entry.kind === "layout"),
  ];
}

/**
 * The unpublished parts, one row each: a checkbox for each the author may
 * publish, checked unless in `unchecked`, and the reason beside each they
 * may not. Drawn by the publish question and by the part of "Choose what to
 * publish…" that asks it.
 */
export function DependencyRows({
  entries,
  unchecked,
  onUncheckedChange,
  disabled = false,
}: {
  /** The parts, in the order they are listed (`listedOrder`). */
  entries: readonly UnpublishedDependency[];
  unchecked: ReadonlySet<string>;
  onUncheckedChange: (
    change: (previous: ReadonlySet<string>) => ReadonlySet<string>
  ) => void;
  /** Whether the checkboxes are held, as when none is to be published. */
  disabled?: boolean;
}): JSX.Element | null {
  const listId = useId();
  if (entries.length === 0) return null;
  return (
    <ul
      id={listId}
      aria-label="Not published"
      className="max-h-64 divide-y divide-border overflow-y-auto rounded-md border border-border"
    >
      {entries.map(entry => {
        const key = keyOf(entry);
        const withheld = withheldBecause(entry);
        const checkboxId = `${listId}-${key}`;
        const Icon = entry.kind === "layout" ? PanelRight : Component;
        return (
          <li key={key} className="flex items-center gap-3 px-3 py-2">
            {withheld === null ? (
              <Checkbox
                id={checkboxId}
                checked={!unchecked.has(key)}
                disabled={disabled}
                onCheckedChange={checked => {
                  onUncheckedChange(previous => {
                    const next = new Set(previous);
                    if (checked === true) next.delete(key);
                    else next.add(key);
                    return next;
                  });
                }}
              />
            ) : (
              <span aria-hidden className="size-4 shrink-0" />
            )}
            <Icon
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            <label
              htmlFor={withheld === null ? checkboxId : undefined}
              // Wrapped rather than cut off: a long title is read whole.
              className="min-w-0 flex-1 text-sm break-words"
            >
              {nameOf(entry)}
              <span className="sr-only">
                {entry.kind === "layout" ? ", header & footer" : ", component"}
              </span>
            </label>
            {withheld === null ? null : (
              <span className="shrink-0 text-xs text-muted-foreground">
                {withheld}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
