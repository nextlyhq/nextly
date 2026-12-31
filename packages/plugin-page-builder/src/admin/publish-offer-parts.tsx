"use client";

/**
 * What the publish question is made of, shared by the question asked before
 * a page goes live (`publish-offer`) and the part of "Choose what to
 * publish…" that asks it for chosen languages (`publish-offer-section`): the
 * readiness request, the publish of the parts chosen, the report of those
 * left unpublished, the list of parts the author chooses from, and the
 * shared styles with design changes waiting, with their own choice.
 *
 * @module admin/publish-offer-parts
 */
import { writePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { Checkbox, toast } from "@nextlyhq/ui";
import {
  Component,
  Palette,
  PanelRight,
  TriangleAlert,
  Variable,
  type LucideIcon,
} from "lucide-react";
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

import { namedList } from "./conflict-words";
import type { DesignChangeItem } from "./editor/design/design-changes";
import {
  pageStyleItems,
  type NeededDesignChange,
  type PageStyleChanges,
} from "./page-style-question";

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

/** The design changes chosen to go live with a page, and how they are published. */
export interface ChosenDesignChanges {
  /** Every one chosen, in every question that asked: published in one go. */
  readonly items: readonly DesignChangeItem[];
  readonly publish: (items: readonly DesignChangeItem[]) => Promise<void>;
}

/** What the author chose to go live with a page, as one publish puts it. */
export interface ChosenWithPage {
  /** The design changes chosen to go too; null where none was. */
  readonly design: ChosenDesignChanges | null;
  /** The parts chosen to go too, in the order they are published. */
  readonly parts: readonly UnpublishedDependency[];
  /** The answer that named the parts. */
  readonly readiness: PublishReadinessResponse | null;
}

/**
 * Puts live what the author chose to go with a page, before it goes, in the
 * one order every publish question uses, once every question is answered
 * and every check made: the design changes first, every one chosen in one
 * publish, as listed, so a refusal (someone changed one since, which it
 * names) leaves nothing live, the parts and the page included; then the
 * parts, each as the author. Called off between them, nothing more is
 * published.
 */
export async function publishWithPage(
  chosen: ChosenWithPage,
  subject: PublishSubject,
  signal?: AbortSignal
): Promise<void> {
  const { design } = chosen;
  if (design !== null && design.items.length > 0) {
    if (signal?.aborted === true) {
      throw new DOMException("The publish was called off.", "AbortError");
    }
    await design.publish(design.items);
  }
  if (chosen.parts.length > 0 && chosen.readiness !== null) {
    const result = await publishChosen(chosen.parts, signal);
    reportLeftUnpublished(result, chosen.readiness, subject);
  }
}

/**
 * Say which documents the author asked for stayed unpublished, and why: the
 * one report every publish of the parts chosen makes (`publishWithPage`).
 */
function reportLeftUnpublished(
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

/** How a list of parts is drawn: a bordered list that scrolls past a height. */
const PART_LIST_CLASS =
  "max-h-64 divide-y divide-border overflow-y-auto rounded-md border border-border";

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
    <ul id={listId} aria-label="Not published" className={PART_LIST_CLASS}>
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

/** What the shared styles' part says, in one place for its tests. */
export const STYLE_PART_WORDS = {
  heading: (count: number, subject: PublishSubject): string =>
    count === 1
      ? `This ${subject} uses a shared style with design changes that aren't published`
      : `This ${subject} uses ${String(count)} shared styles with design changes that aren't published`,
  consequence: (subject: PublishSubject): string =>
    `Until they're published, visitors see this ${subject}'s blocks with the styles as last published, and without any style made since.`,
  list: "Shared styles with design changes not published",
  /** Beside a new variable the styles name, which goes live with them. */
  needed: (styles: number): string =>
    styles === 1
      ? "New variable this style uses"
      : "New variable these styles use",
  /**
   * Beside the live default ★ of a block type one of the styles is the
   * default of now, whose change, taking its ★ away, goes live with them.
   */
  unstarred: (styles: number): string =>
    styles === 1
      ? "Old ★ default, unstarred for this style"
      : "Old ★ default, unstarred for these styles",
  publishToo: "Publish design changes too",
  /** The leading choice's words while the design changes go with it. */
  withThem: (subject: PublishSubject): string =>
    `Publish ${subject} with design changes`,
  /** Said once the author unticks them, before the page goes live alone. */
  alone: (names: string, count: number, subject: PublishSubject): string =>
    `Only the ${subject} goes live. ${names} ${
      count === 1 ? "stays" : "stay"
    } as last published, so visitors see its blocks without these design changes.`,
  /** Said to an author who may not publish them, with the reason. */
  mayNot: (names: string, count: number, subject: PublishSubject): string =>
    `You can't publish design changes, so only the ${subject} goes live. ${names} ${
      count === 1 ? "stays" : "stay"
    } as last published until someone who can change the site's design publishes ${
      count === 1 ? "it" : "them"
    }.`,
} as const;

/**
 * How a change the styles need is drawn, by why it goes with them: a new
 * variable they name by the variable's icon, and the old default ★ of a
 * block type by a style's, each with the words that say why.
 */
const NEED_ROWS: Record<
  NeededDesignChange["because"],
  {
    readonly Icon: LucideIcon;
    readonly words: (styles: number) => string;
  }
> = {
  variable: { Icon: Variable, words: STYLE_PART_WORDS.needed },
  starred: { Icon: Palette, words: STYLE_PART_WORDS.unstarred },
};

/**
 * The design changes that go live with the page: every one named, the
 * styles' and the changes they need (`pageStyleItems`), where they are
 * offered to this author and left ticked, else none. The one place the
 * dialog and "Choose what to publish…" decide it, so the words and the
 * publish agree, and a style never goes without a change it needs.
 */
export function stylesChosen(
  styles: PageStyleChanges | null,
  publishToo: boolean
): readonly DesignChangeItem[] {
  return styles !== null && styles.mayPublish && publishToo
    ? pageStyleItems(styles)
    : [];
}

/**
 * The shared styles a page draws with whose design changes aren't published:
 * one row each by name, then a row for each change they need, which goes
 * with them, as the Design panel lists each change it publishes: a new
 * variable they name, or the old default ★ of a block type they take over;
 * "Publish design changes too", ticked to begin with, for an author who may
 * publish them; and, while they stay behind, what that leaves visitors
 * seeing. An author who may not publish them is told why, with no choice to
 * make. Drawn by the publish question and by the part of "Choose what to
 * publish…" that asks it.
 */
export function StylePart({
  styles,
  subject,
  publishToo,
  onPublishTooChange,
  disabled = false,
}: {
  styles: PageStyleChanges;
  subject: PublishSubject;
  publishToo: boolean;
  onPublishTooChange: (publishToo: boolean) => void;
  /** Whether the choice is held, as while a confirm runs. */
  disabled?: boolean;
}): JSX.Element {
  const checkboxId = useId();
  const count = styles.items.length;
  const names = namedList(styles.items.map(item => item.name));
  const warning = !styles.mayPublish
    ? STYLE_PART_WORDS.mayNot(names, count, subject)
    : publishToo
      ? null
      : STYLE_PART_WORDS.alone(names, count, subject);
  return (
    <div className="space-y-2">
      <ul aria-label={STYLE_PART_WORDS.list} className={PART_LIST_CLASS}>
        {styles.items.map(item => (
          <li key={item.key} className="flex items-center gap-3 px-3 py-2">
            <Palette
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 flex-1 text-sm break-words">
              {item.name}
            </span>
            <span className="sr-only">, shared style</span>
          </li>
        ))}
        {styles.needs.map(item => {
          // Each drawn by why it goes, with the same tokens as the rows above.
          const { Icon, words } = NEED_ROWS[item.because];
          return (
            <li key={item.key} className="flex items-center gap-3 px-3 py-2">
              <Icon
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 text-sm break-words">
                {item.name}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {words(count)}
              </span>
            </li>
          );
        })}
      </ul>
      {styles.mayPublish ? (
        <div className="flex items-center gap-2">
          <Checkbox
            id={checkboxId}
            checked={publishToo}
            disabled={disabled}
            onCheckedChange={checked => onPublishTooChange(checked === true)}
          />
          <label htmlFor={checkboxId} className="text-sm">
            {STYLE_PART_WORDS.publishToo}
          </label>
        </div>
      ) : null}
      {warning === null ? null : (
        // A live region: unticking says what it leaves visitors seeing.
        <p role="status" className="flex items-start gap-2 text-sm">
          <TriangleAlert
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-warning"
          />
          <span>{warning}</span>
        </p>
      )}
    </div>
  );
}
