/**
 * `ctx.publicDocuments` and `ctx.site.ownHosts`, as the SDK names them.
 *
 * What these pin: the helper is optional on the context (a plugin the app
 * did not grant it has none), its options are exactly the three a caller may
 * set, so no header, method, body or redirect mode can be passed to it, and
 * its answer is the closed set of outcomes a caller switches on. The site's
 * own hosts are a read-only list of strings. Checked by `check-types`.
 */
import { expectTypeOf } from "vitest";

import type {
  PluginContext,
  PluginPublicDocuments,
  PluginSiteView,
  PublicDocumentAnswer,
  PublicDocumentOptions,
  PublicDocumentRefusal,
} from "@nextlyhq/plugin-sdk";

// The whole surface in one comparison, so a member gained or lost, an option
// added (a header, a method, a body), an outcome widened or a list made
// writable makes the two types differ.
expectTypeOf<{
  member: PluginContext["publicDocuments"];
  fetch: PluginPublicDocuments["fetch"];
  options: PublicDocumentOptions;
  refusal: PublicDocumentRefusal;
  answer: PublicDocumentAnswer;
  ownHosts: PluginSiteView["ownHosts"];
}>().toEqualTypeOf<{
  member: PluginPublicDocuments | undefined;
  fetch: (
    url: string,
    options?: PublicDocumentOptions
  ) => Promise<PublicDocumentAnswer>;
  options: {
    readonly accept?: string;
    readonly maxBytes?: number;
    readonly timeoutMs?: number;
  };
  refusal: "url" | "scheme" | "port" | "address" | "redirect";
  answer:
    | {
        readonly outcome: "answered";
        readonly status: number;
        readonly contentType: string | null;
        readonly cacheControl: string | null;
        readonly body: string;
      }
    | { readonly outcome: "refused"; readonly reason: PublicDocumentRefusal }
    | { readonly outcome: "too-large" }
    | { readonly outcome: "timed-out" }
    | { readonly outcome: "unreachable" };
  ownHosts: readonly string[];
}>();
