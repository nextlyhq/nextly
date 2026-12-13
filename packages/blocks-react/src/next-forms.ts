/**
 * What a routed page's forms need to be sent: the receiver they post to,
 * the stored document each drawn document is, the path a visitor comes back
 * to, and a picked provider form's description, from the page builder's
 * `site-forms` service (`SITE_FORMS_SERVICE`).
 *
 * A route fills `ctx.forms` from it on every page it draws, so a Form block
 * on a published page posts with no script. Where the instance offers no
 * such service (no page builder), the page's forms have nowhere to post and
 * `ctx.forms` is left out.
 *
 * Reachable only from `next.ts`, because its reads go through
 * `nextly/runtime`: the package root stays usable with no CMS behind it.
 *
 * @module next-forms
 */
import { cachedFind, requireNextly, servedAddress } from "nextly/runtime";
import type { RenderContext, RequestLanguage } from "nextly/runtime";

// The package's own server-function entry, by its published name, so the
// bundle keeps it a module of its own whose `"use server"` Next.js honors.
import { sendPageForm } from "@nextlyhq/blocks-react/form-send";

import type {
  FormDrawing,
  FormReference,
  FormUnavailableDrawing,
  PageFormSend,
  PageForms,
} from "./context";
import { emitPath, listPageSlug } from "./next-entry-paths";
import { offeredSiteForms, type SiteFormsService } from "./resolver";

/**
 * The key a route hands the render the stored row whose document it draws
 * under, where that is not the entry itself: the template drawing an
 * entry. A name no collection's field can take.
 */
export const FORM_DOCUMENT_KEY = "__nextlyFormDocument";

/**
 * A stored row holding a drawn document: its collection, id and field, or a
 * collection's entry drawn by its design (`design`).
 */
interface StoredDocumentRow {
  readonly collection: string;
  readonly id: string;
  readonly field: string;
  readonly design?: boolean;
  /** The address the route serves the drawn page at, its mount included. */
  readonly returnTo?: string;
}

/** The row a route set under {@link FORM_DOCUMENT_KEY}, if it set one. */
function setRow(
  entry: Readonly<Record<string, unknown>>
): StoredDocumentRow | undefined {
  const value: unknown = entry[FORM_DOCUMENT_KEY];
  if (typeof value !== "object" || value === null) return undefined;
  const { collection, id, field, design, returnTo } = value as Record<
    string,
    unknown
  >;
  return typeof collection === "string" &&
    typeof id === "string" &&
    typeof field === "string"
    ? {
        collection,
        id,
        field,
        ...(design === true ? { design } : {}),
        ...(typeof returnTo === "string" ? { returnTo } : {}),
      }
    : undefined;
}

/** What a route knows of the page it draws, for its forms. */
interface PageFormsInput {
  /**
   * The installed plugins' services, where `site-forms` is offered: the
   * process's instance's where not given.
   */
  readonly plugins?: () => Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
  readonly entry: Readonly<Record<string, unknown>>;
  /** The entry's field the page draws. */
  readonly field: string;
  /**
   * Where the route found the entry: its collection, the path's segments,
   * the page of its list drawn and where each is served, and its language.
   */
  readonly route: Pick<
    RenderContext,
    "collection" | "slug" | "page" | "listPagePath" | "locale"
  >;
  readonly language: RequestLanguage;
  /** The route's cache scope, which every read it keeps is filed under. */
  readonly cacheScope: string | undefined;
  /** The route's own revalidation window, which a description never outlives. */
  readonly revalidate: number | false | undefined;
}

/** The forms of one routed page, and of each region drawn around it. */
export interface RoutedForms {
  /** The page's own document's forms. */
  readonly page: PageForms;
  /** The forms of a region's component, drawn around the page. */
  readonly region: (componentId: string) => PageForms;
}

/**
 * The path a visitor comes back to: the address this route serves the page
 * at, in the page's language, its list's page included.
 */
async function returnPathOf(input: PageFormsInput): Promise<string> {
  const { route } = input;
  // The address the route itself formed for the page, its mount included.
  const formed = setRow(input.entry)?.returnTo;
  if (formed !== undefined && route.page === undefined) return formed;
  if (route.listPagePath !== undefined) {
    return route.listPagePath(route.page ?? 1);
  }
  const path = emitPath(listPageSlug(route.slug, route.page)) ?? "/";
  return await servedAddress(path, input.language);
}

/**
 * The longest a kept description lives, in seconds. A write to a form expires
 * the tags its provider names ({@link tagsOf}), refreshing every page that
 * draws it at once; this lifetime is for what changes the form with no write
 * at all: its closing time passing, its response limit filling, or a
 * provider that names no tags.
 */
const DESCRIPTION_LIFETIME = 60;

/**
 * The tags a change to `form` expires, as the service's provider names them:
 * only non-blank strings, and none where it names none or fails to. A
 * provider that cannot name its tags costs its pages the refresh a write
 * brings, never the page itself.
 */
function tagsOf(service: SiteFormsService, form: FormReference): string[] {
  if (typeof service.cacheTags !== "function") return [];
  let named: unknown;
  try {
    named = service.cacheTags(form);
  } catch {
    return [];
  }
  if (!Array.isArray(named)) return [];
  return named.filter(
    (tag): tag is string => typeof tag === "string" && tag.trim() !== ""
  );
}

/**
 * A description read as the public reads it, kept under the tags a change to
 * its form expires, and no longer than a short while.
 */
function cachedDescribe(
  service: SiteFormsService,
  locale: string | undefined,
  revalidate: number | false | undefined,
  /** Filed under, so sites sharing a cache never draw each other's forms. */
  scope: string | undefined
): PageForms["describe"] {
  return async (form: FormReference) =>
    await cachedFind<FormDrawing | FormUnavailableDrawing>(
      async () => await service.describe(form, locale),
      {
        // Read inside the page's render, so these tags are the page's too:
        // the form's write refreshes exactly the pages that draw it.
        tags: tagsOf(service, form),
        keyParts: [
          "nextly-form-description",
          scope ?? "",
          form.provider,
          form.ref,
          locale ?? "",
        ],
        revalidate:
          typeof revalidate === "number"
            ? Math.min(revalidate, DESCRIPTION_LIFETIME)
            : DESCRIPTION_LIFETIME,
      }
    );
}

/**
 * The plugins of the instance a route was given, where it is one rather than
 * a reader of one: its page builder is the one whose receiver the site's
 * forms post to, and the process's instance may be another site's, or none.
 * Empty where the route was given no instance carrying plugins.
 */
export function ownPlugins(
  nextly: object | undefined
): Pick<PageFormsInput, "plugins"> {
  const plugins: unknown =
    nextly !== undefined && "plugins" in nextly ? nextly.plugins : undefined;
  return typeof plugins === "object" && plugins !== null
    ? {
        plugins: () =>
          plugins as ReturnType<NonNullable<PageFormsInput["plugins"]>>,
      }
    : {};
}

/**
 * How the page takes its forms' posts itself, where it can: its page builder
 * takes posts on the page (`take`), and that page builder is the process's
 * own, the one the page's server function reaches. A route given an
 * instance of its own leaves its forms posting to that instance's receiver.
 */
function pageSend(
  service: SiteFormsService,
  input: PageFormsInput,
  returnTo: string
): PageFormSend | undefined {
  if (input.plugins !== undefined || typeof service.take !== "function") {
    return undefined;
  }
  return { action: sendPageForm, page: `${appBasePath()}${returnTo}` };
}

/** The app's base path without a trailing slash, or `""`. */
function appBasePath(): string {
  return (process.env.__NEXT_ROUTER_BASEPATH ?? "").replace(/\/+$/, "");
}

/**
 * The forms of the page a route draws, or `undefined` where the instance
 * offers no `site-forms` service, or none that can be read.
 */
export async function routedFormsFor(
  input: PageFormsInput
): Promise<RoutedForms | undefined> {
  let service: SiteFormsService | undefined;
  try {
    service = offeredSiteForms(
      (input.plugins ?? (() => requireNextly().plugins))()
    );
  } catch {
    return undefined;
  }
  if (service === undefined) return undefined;
  const offered = service;
  const returnTo = await returnPathOf(input);
  const describe = cachedDescribe(
    offered,
    input.route.locale,
    input.revalidate,
    input.cacheScope
  );
  const row = setRow(input.entry) ?? {
    collection: input.route.collection,
    id: typeof input.entry.id === "string" ? input.entry.id : "",
    field: input.field,
  };
  const send = pageSend(offered, input, returnTo);
  const formsOf = (document: string | undefined): PageForms => ({
    action: offered.action,
    returnTo,
    describe,
    ...(document === undefined ? {} : { document }),
    ...(send === undefined ? {} : { send }),
  });
  return {
    page: formsOf(row.id === "" ? undefined : offered.documentOf(row)),
    region: componentId => formsOf(offered.componentDocument(componentId)),
  };
}
