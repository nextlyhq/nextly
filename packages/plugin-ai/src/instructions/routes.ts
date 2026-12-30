/**
 * The owner's instructions over the plugin's routes: the only way a person
 * reads or changes them, since the collection answers no one through the
 * generic API.
 *
 * - Reading (the instructions and a part's history) asks for "Manage AI
 *   settings", which sees every part, or "Use AI", which sees the brand
 *   voice and the instructions for collections and Singles its holder may
 *   read, never the protected terms or a field's instruction.
 * - Changing asks for "Manage AI settings", in the route itself. A change is
 *   checked before anything is stored, written as the system with the
 *   person as the version's author, and one activity-log row says who
 *   changed which part, never the text.
 */
import {
  NextlyError,
  respondDoc,
  respondList,
  respondMutation,
  type PluginAuditKindDeclaration,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { changeBy, jsonBody, MANAGE_AI_SETTINGS } from "../keys/routes";
import { AI_PERMISSION_REFS } from "../permissions";
import { siteOf } from "../pipeline/site";

import {
  AI_INSTRUCTION_MAX_LENGTH,
  AI_PROTECTED_TERM_MAX_LENGTH,
  AI_PROTECTED_TERMS_MAX_LENGTH,
} from "./limits";
import {
  BRAND_VOICE_KEY,
  declaredField,
  instructionKey,
  PROTECTED_TERMS_KEY,
  protectedTerms,
  storedText,
  parseTarget,
  textProblem,
  type InstructionKind,
  type InstructionTarget,
} from "./rules";
import {
  brandVoiceRow,
  instructionRow,
  instructionsStore,
  protectedTermsRow,
  type StoredInstruction,
} from "./store";

/**
 * The activity-log kind a change writes: who changed which part (the brand
 * voice, the protected terms or an instruction), whether it was saved or
 * removed, and through which door. Never the text, which the instructions'
 * own history keeps.
 */
export const INSTRUCTIONS_AUDIT_KIND: PluginAuditKindDeclaration = {
  kind: "nextlyhq-plugin-ai.instructions-changed",
  type: "settings",
  label: "AI instructions changed",
  metadataKeys: ["part", "change", "via"],
};

/** Answers no shared cache may keep: they hold the owner's own text. */
const PRIVATE = { headers: { "Cache-Control": "private, no-store" } };

const BRAND_VOICE_BODY = z.strictObject({ text: z.unknown() });
const TERMS_BODY = z.strictObject({ terms: z.unknown() });
const ITEM_BODY = z.strictObject({
  collection: z.unknown(),
  field: z.unknown().optional(),
  text: z.unknown(),
});

/** A refusal of what was sent, in the words a person reads. */
function refused(message: string, reason: string): NextlyError {
  return NextlyError.invalidInput({
    message,
    logContext: { reason: `ai-instructions-${reason}` },
  });
}

/**
 * Who reads the instructions: a holder of "Manage AI settings", who sees
 * every part, or a holder of "Use AI" alone, who sees what {@link maySee}
 * allows, asked per collection or Single they may read.
 */
type InstructionsReader =
  | { readonly all: true }
  | {
      readonly all: false;
      mayRead(collection: string): Promise<boolean>;
    };

/**
 * The caller as a reader of the instructions, refused unless they may use
 * AI or manage its settings. Every AI permission is a plugin one, checked
 * through the caller as the route's own permission check would.
 */
async function readerOf(ctx: PluginRouteContext): Promise<InstructionsReader> {
  const caller = ctx.caller;
  if (ctx.user === null || caller === null) throw NextlyError.authRequired();
  const { use, manage } = AI_PERMISSION_REFS;
  if (await caller.can(manage.action, manage.resource)) return { all: true };
  if (await caller.can(use.action, use.resource)) {
    // Asked once per collection or Single a request names.
    const asked = new Map<string, Promise<boolean>>();
    return {
      all: false,
      mayRead: collection => {
        let answer = asked.get(collection);
        if (answer === undefined) {
          answer = caller.can("read", collection);
          asked.set(collection, answer);
        }
        return answer;
      },
    };
  }
  throw NextlyError.forbidden({
    logContext: { reason: "ai-instructions-read-refused" },
  });
}

/** One part of the instructions, as a reader is asked about it. */
interface Part {
  readonly kind: InstructionKind;
  /** An instruction's collection or Single, and its field or null. */
  readonly collection: string | null;
  readonly field: string | null;
}

/**
 * Whether `reader` may see `part`, the one rule every read route asks. A
 * holder of "Use AI" alone sees the brand voice (the site's tone, which
 * shapes every run they start), never the protected terms (they can name
 * products not yet released), and the instruction for a collection or
 * Single they may read. Not a field's instruction: whether a field may be
 * read is decided by its own read rules, entry by entry, which a plugin
 * can't ask for a field on its own, so a field's instruction stays with
 * those who manage the AI settings. A run still sends it when the run's
 * content read let the field through.
 */
async function maySee(
  reader: InstructionsReader,
  part: Part
): Promise<boolean> {
  if (reader.all) return true;
  if (part.kind === "brand-voice") return true;
  if (part.kind !== "instruction" || part.collection === null) return false;
  return part.field === null && (await reader.mayRead(part.collection));
}

/** Refuses a part the reader may not see: a plain refusal, never the part. */
async function requirePart(
  reader: InstructionsReader,
  part: Part
): Promise<void> {
  if (await maySee(reader, part)) return;
  throw NextlyError.forbidden({
    logContext: { reason: "ai-instructions-part-refused" },
  });
}

/**
 * An instruction's target as sent (a missing or empty field is the whole
 * collection or Single), refused unless both names are well formed.
 */
function wellFormedTarget(sent: {
  collection: unknown;
  field: unknown;
}): InstructionTarget {
  const parsed = parseTarget(sent);
  if (parsed.problem !== null) throw refused(parsed.problem, "target-invalid");
  return parsed.target;
}

/**
 * An instruction's target from what was sent, its field spelled as the
 * collection or Single declares it: the one spelling its row is kept under
 * and a run asks for, so a save, a removal and a history read of `BODY`
 * all reach the field `body`. Saving (`"save"`) is refused unless the site
 * has the collection or Single and the field; finding a stored one
 * (`"find"`) falls back to the name exactly as sent where the site no
 * longer has either, so an instruction for a field since removed can still
 * be read and removed. A name two fields differing only in case could both
 * be is refused either way, rather than guessed.
 */
async function targetOf(
  ctx: PluginRouteContext,
  sent: { collection: unknown; field: unknown },
  mode: "save" | "find"
): Promise<InstructionTarget> {
  const target = wellFormedTarget(sent);
  const facts = await siteOf(ctx).collectionFacts(target.collection);
  if (facts.kind === "none") {
    if (mode === "find") return target;
    throw refused(
      `The site has no collection or Single named ${JSON.stringify(target.collection)}.`,
      "target-unknown"
    );
  }
  // A collection whose fields the site doesn't list keeps the name as sent.
  if (target.field === null || facts.declaredNames === undefined) {
    return target;
  }
  const resolved = declaredField(
    facts.declaredNames,
    target.collection,
    target.field
  );
  if (resolved.problem === null) {
    return { collection: target.collection, field: resolved.field };
  }
  const gone = !facts.declaredNames.some(
    name => name.toLowerCase() === target.field?.toLowerCase()
  );
  if (mode === "find" && gone) return target;
  throw refused(resolved.problem, "field-unknown");
}

/**
 * A stored instruction's target from what was sent: the row kept under the
 * name exactly as sent, where there is one, and otherwise the target as a
 * save would resolve it. Exact first, so a row kept under a field's earlier
 * spelling (`instruction:pages:Summary`, the field since declared
 * `summary`) can still be read and removed. Compared here, not by the
 * database, which may compare keys without regard to case.
 */
async function storedTarget(
  ctx: PluginRouteContext,
  sent: { collection: unknown; field: unknown }
): Promise<InstructionTarget> {
  const exact = wellFormedTarget(sent);
  const key = instructionKey(exact);
  const kept = await instructionsStore(ctx).readKeys([key]);
  if (kept.some(row => row.partKey === key)) return exact;
  return targetOf(ctx, sent, "find");
}

/** The target a query names, as `?collection=posts&field=title`. */
function queryTarget(req: Request): { collection: unknown; field: unknown } {
  const query = new URL(req.url).searchParams;
  return {
    collection: query.get("collection") ?? undefined,
    field: query.get("field") ?? undefined,
  };
}

/** One row written to the activity log for a change that changed something. */
async function audit(
  ctx: PluginRouteContext,
  req: Request,
  part: InstructionKind,
  change: "saved" | "removed"
): Promise<void> {
  const by = changeBy(ctx, req);
  await ctx.audit?.write({
    kind: INSTRUCTIONS_AUDIT_KIND.kind,
    actorUserId: by.actorUserId,
    ...(by.request === undefined ? {} : { request: by.request }),
    metadata: { part, change, via: by.via },
  });
}

/** The rows' instructions the reader may see, as the screen lists them. */
async function instructionsFor(
  rows: readonly StoredInstruction[],
  reader: InstructionsReader
): Promise<{ collection: string; field: string | null; text: string }[]> {
  const listed: { collection: string; field: string | null; text: string }[] =
    [];
  for (const row of rows) {
    const collection = row.kind === "instruction" ? row.contentType : null;
    if (collection === null) continue;
    const field = row.field || null;
    if (await maySee(reader, { kind: "instruction", collection, field })) {
      listed.push({ collection, field, text: row.text ?? "" });
    }
  }
  return listed;
}

/**
 * The instructions as the screen reads them, and the limits: every part
 * for a reader who sees all (`access: "all"`), and otherwise the brand
 * voice and what {@link maySee} allows (`access: "readable"`), with no
 * terms.
 */
async function readInstructions(
  ctx: PluginRouteContext,
  reader: InstructionsReader
) {
  const rows = await instructionsStore(ctx).readAll();
  const at = (key: string) => rows.find(row => row.partKey === key);
  const instructions = await instructionsFor(rows, reader);
  const limits = {
    maxLength: AI_INSTRUCTION_MAX_LENGTH,
    termMaxLength: AI_PROTECTED_TERM_MAX_LENGTH,
    termsMaxLength: AI_PROTECTED_TERMS_MAX_LENGTH,
  };
  const brandVoice = at(BRAND_VOICE_KEY)?.text ?? "";
  if (!reader.all) {
    return { access: "readable", brandVoice, instructions, limits };
  }
  return {
    access: "all",
    brandVoice,
    protectedTerms: at(PROTECTED_TERMS_KEY)?.terms ?? [],
    instructions,
    limits,
  };
}

/**
 * The key a history or version read names: one part, by `?part=` and, for
 * an instruction, its target.
 */
async function historyPart(
  ctx: PluginRouteContext,
  req: Request
): Promise<Part & { readonly key: string }> {
  const query = new URL(req.url).searchParams;
  const part = query.get("part");
  const none = { collection: null, field: null };
  if (part === "brand-voice") {
    return { key: BRAND_VOICE_KEY, kind: "brand-voice", ...none };
  }
  if (part === "protected-terms") {
    return { key: PROTECTED_TERMS_KEY, kind: "protected-terms", ...none };
  }
  if (part === "instruction") {
    const target = await storedTarget(ctx, queryTarget(req));
    return { key: instructionKey(target), kind: "instruction", ...target };
  }
  throw refused(
    "Say which part's history to read: brand-voice, protected-terms or instruction.",
    "history-part-invalid"
  );
}

/** The routes of the owner's instructions. */
export function instructionsRoutes(): PluginRoute[] {
  return [
    {
      method: "GET",
      path: "/instructions",
      checksAccess: true,
      handler: async (_req, ctx) => {
        const reader = await readerOf(ctx);
        return respondDoc(await readInstructions(ctx, reader), PRIVATE);
      },
    },
    {
      method: "GET",
      path: "/instructions/history",
      checksAccess: true,
      handler: async (req, ctx) => {
        const reader = await readerOf(ctx);
        const part = await historyPart(ctx, req);
        await requirePart(reader, part);
        const versions = await instructionsStore(ctx).history(part.key);
        return respondList(
          [...versions],
          {
            total: versions.length,
            page: 1,
            limit: Math.max(versions.length, 1),
            totalPages: 1,
            hasNext: false,
            hasPrev: false,
          },
          PRIVATE
        );
      },
    },
    {
      method: "GET",
      path: "/instructions/version",
      checksAccess: true,
      handler: async (req, ctx) => {
        const reader = await readerOf(ctx);
        const part = await historyPart(ctx, req);
        await requirePart(reader, part);
        const versionNo = Number(new URL(req.url).searchParams.get("version"));
        if (!Number.isInteger(versionNo) || versionNo < 1) {
          throw refused(
            "Say which version to read, by its number.",
            "version-invalid"
          );
        }
        const version = await instructionsStore(ctx).version(
          part.key,
          versionNo
        );
        if (version === null) {
          throw NextlyError.notFound({
            logContext: { reason: "ai-instructions-version-not-found" },
          });
        }
        return respondDoc(version, PRIVATE);
      },
    },
    {
      method: "PUT",
      path: "/instructions/brand-voice",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const body = BRAND_VOICE_BODY.safeParse(await jsonBody(req));
        const text = body.success ? body.data.text : undefined;
        const problem = textProblem("brand-voice", text);
        if (problem !== null) throw refused(problem, "brand-voice-invalid");
        const saved = await instructionsStore(ctx).save(
          brandVoiceRow(storedText(String(text))),
          ctx.user
        );
        if (saved.changed) await audit(ctx, req, "brand-voice", "saved");
        return respondMutation("The brand voice is saved.", {
          brandVoice: saved.row.text ?? "",
        });
      },
    },
    {
      method: "PUT",
      path: "/instructions/protected-terms",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const body = TERMS_BODY.safeParse(await jsonBody(req));
        const checked = protectedTerms(
          body.success ? body.data.terms : undefined
        );
        if (checked.problem !== null) {
          throw refused(checked.problem, "terms-invalid");
        }
        const saved = await instructionsStore(ctx).save(
          protectedTermsRow(checked.terms),
          ctx.user
        );
        if (saved.changed) await audit(ctx, req, "protected-terms", "saved");
        return respondMutation("The protected terms are saved.", {
          protectedTerms: saved.row.terms ?? [],
        });
      },
    },
    {
      method: "PUT",
      path: "/instructions/item",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const body = ITEM_BODY.safeParse(await jsonBody(req));
        if (!body.success) {
          throw refused(
            "Send the instruction's collection, its field if it is for one, and its text.",
            "item-body-invalid"
          );
        }
        const problem = textProblem("instruction", body.data.text);
        if (problem !== null) throw refused(problem, "instruction-invalid");
        const target = await targetOf(
          ctx,
          {
            collection: body.data.collection,
            field: body.data.field,
          },
          "save"
        );
        const saved = await instructionsStore(ctx).save(
          instructionRow(target, storedText(String(body.data.text))),
          ctx.user
        );
        if (saved.changed) await audit(ctx, req, "instruction", "saved");
        return respondMutation("The instruction is saved.", {
          collection: target.collection,
          field: target.field,
          text: saved.row.text ?? "",
        });
      },
    },
    {
      method: "DELETE",
      path: "/instructions/item",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const target = await storedTarget(ctx, queryTarget(req));
        const removed = await instructionsStore(ctx).remove(
          instructionKey(target),
          ctx.user
        );
        if (removed) await audit(ctx, req, "instruction", "removed");
        return respondMutation(
          removed
            ? "The instruction is removed."
            : "There was no such instruction.",
          { collection: target.collection, field: target.field, removed }
        );
      },
    },
  ];
}
