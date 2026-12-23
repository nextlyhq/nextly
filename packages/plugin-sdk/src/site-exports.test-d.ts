/**
 * The site view a plugin reads, as the SDK types it.
 *
 * What these pin: the environment is exactly the three environments, the
 * reading is the environment and the held flag and nothing a plugin can change
 * (both read-only), and the view offers a read, the plugin's bulk sends, the
 * declaration of what it holds, the production addresses and the site's own
 * hosts (each a read-only list of strings), and nothing that sets the
 * environment.
 * A bulk send's declaration, its decision, its handlers and the held send
 * they are handed are pinned field by field, as is a held kind. Each is an
 * assertion the checker evaluates, so an environment widened to a string, a
 * writable field or list, a setter added to the view, or a field gained or
 * lost fails here.
 */
import { expectTypeOf } from "vitest";

import type {
  PluginBulkSendDeclaration,
  PluginBulkSendDecision,
  PluginBulkSendHandlers,
  PluginBulkSends,
  PluginContext,
  PluginHeldKind,
  PluginHeldSend,
  PluginSiteReading,
  PluginSiteView,
  SiteEnvironment,
} from "@nextlyhq/plugin-sdk";

// The whole surface in one comparison: the context's `site` is the SDK's
// named view, which offers `read`, the plugin's bulk sends, `declareHeld` and
// the production addresses, and nothing that sets the environment; the
// reading is the environment and the held flag, both read-only, and the
// environment is exactly the three environments. A bulk send's declaration, its decision, its handlers and the
// held send they are handed (read-only, with nothing core keeps for itself:
// no id, no owner), and a held kind, are each spelled out. Any of those
// changing makes the two types differ.
expectTypeOf<{
  site: PluginContext["site"];
  view: PluginSiteView;
  reading: PluginSiteReading;
  environment: SiteEnvironment;
  bulkSends: PluginBulkSends;
  declaration: PluginBulkSendDeclaration;
  decision: PluginBulkSendDecision;
  handlers: PluginBulkSendHandlers;
  heldSend: PluginHeldSend;
  heldKind: PluginHeldKind;
}>().toEqualTypeOf<{
  site: PluginSiteView;
  view: {
    read(): Promise<PluginSiteReading>;
    readonly bulkSends: PluginBulkSends;
    declareHeld(kind: string, held: PluginHeldKind): void;
    readonly productionAddresses: readonly string[];
    readonly ownHosts: readonly string[];
  };
  reading: {
    readonly environment: "local" | "staging" | "production";
    readonly held: boolean;
  };
  environment: "local" | "staging" | "production";
  bulkSends: {
    handle(kind: string, handlers: PluginBulkSendHandlers): void;
    declare(send: PluginBulkSendDeclaration): Promise<PluginBulkSendDecision>;
  };
  declaration: {
    kind: string;
    ref: string;
    title: string;
    recipients: number;
    dueAt?: Date;
  };
  decision:
    | { readonly held: false }
    | { readonly held: true; readonly id: string };
  handlers: {
    readonly words: PluginHeldKind["words"];
    release(send: PluginHeldSend): Promise<void>;
    discard?(send: PluginHeldSend): Promise<void>;
  };
  heldSend: Readonly<{
    ref: string;
    kind: string;
    title: string;
    recipients: number;
    dueAt: Date | null;
  }>;
  heldKind: {
    readonly words: Readonly<Record<"one" | "other", string>>;
    count(): Promise<number>;
  };
}>();
