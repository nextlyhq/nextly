/**
 * The public route every form on the site posts to, and the send limit it
 * counts under. What the route checks, and in which order, is the
 * receiver's (`receiver.ts`); this module only hands it the site's own
 * parts: the published reads, the providers, the limiter and the delivery.
 *
 * Public, because a visitor posting a form is signed in to nothing. That
 * waives the route's authentication only: every document is read as the
 * live page reads it, with the public's access where the page has it.
 *
 * @module forms/route
 */
import type { DocumentLimits } from "@nextlyhq/blocks-engine";
import { COMPONENT_DOCUMENT_FIELD } from "@nextlyhq/blocks-react";
import type {
  LimitRule,
  PluginRoute,
  PluginRouteContext,
} from "@nextlyhq/plugin-sdk";

import {
  CONTENT_ADDRESS_SERVICE,
  type ContentAddressService,
} from "../address-claims/content-addresses";
import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGES_SLUG } from "../collections/pages";
import { TEMPLATE_PICKS_SLUG, TEMPLATES_SLUG } from "../collections/templates";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import type { ComponentStore } from "../library-route";

import {
  publishedNode,
  type DefiningStores,
  type PublishedReadApi,
} from "./defining-document";
import { deliverAnswers } from "./deliver";
import type { FormProviders } from "./providers";
import {
  FORM_SEND_RULE,
  FORM_SENDS_PER_MINUTE,
  receiveFormPost,
  type ReceiverDeps,
} from "./receiver";

/** Where forms post, within the plugin's routes. */
export const FORM_RECEIVER_PATH = "/forms/send";

/**
 * The most sends a minute a site may allow one visitor address: the most
 * attempts a plugin's declared limit window may allow, which Nextly holds
 * every `contributes.limits` rule to as it starts.
 */
export const MOST_FORM_SENDS_PER_MINUTE = 10_000;

/**
 * The send limit, declared in code: `perMinute` sends a minute per visitor
 * address, {@link FORM_SENDS_PER_MINUTE} unless the site sets
 * `pageBuilder({ formSendsPerMinute })`. Counted in the deployment's shared
 * limit store (`rateLimit.store`), so every instance of the site counts the
 * same sends.
 *
 * Refused when it is not a whole number from 1 to
 * {@link MOST_FORM_SENDS_PER_MINUTE}, while the config is read: a limit of
 * none would refuse every visitor, and a fractional one cannot be counted.
 */
export function formSendLimits(
  perMinute: number = FORM_SENDS_PER_MINUTE
): Readonly<Record<string, LimitRule>> {
  if (
    !Number.isInteger(perMinute) ||
    perMinute < 1 ||
    perMinute > MOST_FORM_SENDS_PER_MINUTE
  ) {
    throw new Error(
      "[page-builder] `formSendsPerMinute` is how many forms one visitor " +
        "address may send a minute: a whole number from 1 to " +
        `${MOST_FORM_SENDS_PER_MINUTE.toLocaleString("en-US")}, not ` +
        `${String(perMinute)}.`
    );
  }
  return {
    [FORM_SEND_RULE]: {
      type: "window",
      windows: [{ max: perMinute, perMs: 60_000 }],
    },
  };
}

/** Where this site stores each kind of document a form can be defined in. */
export function definingStores(
  self: PluginRouteContext["self"],
  componentStore: ComponentStore
): DefiningStores {
  const slug = (declared: string): string =>
    self.collections[declared] ?? declared;
  return {
    pages: slug(PAGES_SLUG),
    templates: slug(TEMPLATES_SLUG),
    picks: slug(TEMPLATE_PICKS_SLUG),
    layouts: slug(LAYOUTS_SLUG),
    components: {
      collection: componentStore.collection ?? slug(COMPONENTS_SLUG),
      field: componentStore.field || COMPONENT_DOCUMENT_FIELD,
    },
  };
}

/** The route declaration, bound to this page builder's providers and component store. */
export function formReceiverRoute(parts: {
  readonly providers: FormProviders;
  readonly componentStore: ComponentStore;
  /** The site's document limits, which its pages are drawn under. */
  readonly limits?: DocumentLimits;
}): PluginRoute {
  return {
    method: "POST",
    path: FORM_RECEIVER_PATH,
    public: true,
    // Each answer is about one visitor's post and must never be cached.
    noStore: true,
    handler: async (request, ctx) =>
      receiveFormPost(
        request,
        await receiverDeps({
          ...parts,
          stores: definingStores(ctx.self, parts.componentStore),
          rateLimits: ctx.limits,
          logger: ctx.logger,
        })
      ),
  };
}

/**
 * What the receiver reads and reaches for one post, whichever entry took it:
 * its own address, or the page the form is drawn on. One assembly, so both
 * read the published page, count against the same limit and hand on to the
 * same providers and addresses.
 */
export async function receiverDeps(parts: {
  readonly providers: FormProviders;
  readonly stores: DefiningStores;
  /** The site's document limits, which its pages are drawn under. */
  readonly limits?: DocumentLimits;
  /** The plugin's limiter; absent, every send is refused. */
  readonly rateLimits: ReceiverDeps["limits"];
  readonly logger: ReceiverDeps["logger"];
}): Promise<ReceiverDeps> {
  // The Direct API through the plugin SDK, resolved per post, as the
  // plugin's other routes resolve it.
  const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
  const api = (await getCachedNextly()) as unknown as PublishedReadApi;
  return {
    readNode: (document, nodeId, locale) =>
      publishedNode(api, parts.stores, document, nodeId, locale, parts.limits),
    provider: id => parts.providers.get(id),
    limits: parts.rateLimits,
    deliver: (address, answers) => deliverAnswers(address, answers),
    entryAddress: (collection, id, locale, from) =>
      servedAddressOf(api, collection, id, locale, from),
    logger: parts.logger,
  };
}

/**
 * Where the site serves a page or an entry, from the page builder's address
 * store, as the live page's content route reads it; `null` where it serves
 * it nowhere, or the store cannot be read.
 */
async function servedAddressOf(
  api: unknown,
  collection: string,
  id: string,
  locale: string | undefined,
  from: string
): Promise<string | null> {
  const plugins = (api as { plugins?: unknown }).plugins;
  const service = (
    plugins as Record<string, Record<string, unknown> | undefined> | undefined
  )?.[PAGE_BUILDER_PLUGIN_NAME]?.[CONTENT_ADDRESS_SERVICE] as
    | Pick<ContentAddressService, "pathHeldBy">
    | undefined;
  if (typeof service?.pathHeldBy !== "function") return null;
  const path = await service.pathHeldBy(locale, collection, id);
  return path === null ? null : addressInLanguageOf(path, locale, from);
}

/**
 * `path`, the address store's language-free path of a page in `locale`, as
 * the page the visitor sent from was addressed: under that language's
 * segment where the page's own path starts with it (`/de/kontakt` sends to
 * `/de/danke`), and as it is where the page carries none, as the default
 * language and a site mounting one language itself serve their pages.
 */
export function addressInLanguageOf(
  path: string,
  locale: string | undefined,
  from: string
): string {
  if (locale === undefined) return path;
  const segment = from.split("/")[1] ?? "";
  if (segment.toLowerCase() !== locale.toLowerCase()) return path;
  return path === "/" ? `/${segment}` : `/${segment}${path}`;
}
