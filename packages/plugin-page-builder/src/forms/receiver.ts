/**
 * The one place every form on the site posts to.
 *
 * A post is checked in this order, each step before any work it guards:
 *
 * 1. A browser saying the post comes from another site is refused, so a
 *    page elsewhere cannot make its visitors' browsers send through a form
 *    here, each with an allowance of its own.
 * 2. Its size and its number of fields are capped before anything is parsed
 *    from it. A form carrying files names itself in the address it posts
 *    to, so its post is counted against the send limit and the form read
 *    first, and its size capped at what the form's file fields take
 *    together; a post over it is sent back as refused, unread.
 * 3. A filled spam trap is answered exactly as a success, and the post goes
 *    no further: nothing is read, counted, delivered or stored.
 * 4. Sends per visitor address are limited, in the deployment's shared limit
 *    store, before the form is read.
 * 5. The form is read from the PUBLISHED document the post names, by its
 *    node; the browser names which form, never what the form is.
 * 6. A form picked from a provider is handed to it, trimmed to the fields
 *    it describes; a simple form's answers are checked against its own
 *    fields and passed on to its "Send to" address, and stored nowhere.
 * 7. Once a send is accepted, the visitor is sent where the block says: the
 *    picked form's own setting, the block's message, or the page the block
 *    names, read from the stored block and never from the post.
 *
 * Every answer is a `303` back to a path of the same site, with the outcome
 * in the fragment (`#form-<id>-sent`, `-invalid`, `-closed` or `-error`), so
 * the page that is shown again is the same cacheable page and needs no
 * script to say what happened. A return address that is not a same-site path
 * sends the visitor to the site's root instead.
 *
 * Nothing here logs an answer: a failure is logged by its outcome alone.
 *
 * @module forms/receiver
 */
import { migrateDocument, type BlockNode } from "@nextlyhq/blocks-engine";
import type { FormPostTaken, FormRefusedAnswer } from "@nextlyhq/blocks-react";
import {
  form as FORM_BLOCK,
  FORM_HONEYPOT_FIELD,
  FORM_POST_FIELDS as BLOCK_POST_FIELDS,
  formFieldDrawings,
} from "@nextlyhq/blocks-react/blocks";
import type { PluginContext, PluginLimiter } from "@nextlyhq/plugin-sdk";
import type {
  FormAcceptResult,
  FormAfterSending,
  FormDescription,
  FormFieldDescription,
  FormPost,
  FormProvider,
} from "@nextlyhq/plugin-sdk/blocks";

import { checkAnswers, describedAnswers, type CheckedAnswer } from "./answers";
import { servedUnderBase } from "./base-path";
import {
  parseDefiningDocument,
  type DefiningDocument,
} from "./defining-document";
import type { Delivery } from "./deliver";
import { SIMPLE_FORM_PROVIDER } from "./providers";

/**
 * The hidden fields a form posts beside its answers, and the trap. The ones
 * the Form block draws (the document defining the form, its node, the path
 * to come back to, the page's language) are named once, by the block.
 */
const FORM_POST_FIELDS: typeof BLOCK_POST_FIELDS & {
  readonly honeypot: typeof FORM_HONEYPOT_FIELD;
} = {
  ...BLOCK_POST_FIELDS,
  /** The spam trap the Form block draws. */
  honeypot: FORM_HONEYPOT_FIELD,
};

/** The largest post read, in bytes: far past any form a person fills in. */
export const MOST_POST_BYTES: number = 64 * 1024;

/** The most fields one post may carry, its hidden ones included. */
export const MOST_POST_FIELDS = 200;

/**
 * The most files one `file` field is read with, whatever its description
 * says: the cap on a post's size is counted from it.
 */
const MOST_FILES_PER_FIELD = 20;

/** The limit rule a send is counted under (`contributes.limits`). */
export const FORM_SEND_RULE = "form-sends";

/** Sends one visitor address may make in a minute. */
export const FORM_SENDS_PER_MINUTE = 10;

/** The key every visitor shares when their address cannot be read. */
const UNRESOLVED_ADDRESS = "unresolved-address";

/** What a send came to, as the fragment the visitor comes back to says. */
type FormOutcome = "sent" | "invalid" | "closed" | "error";

/** What the receiver needs, so each part can be stood in for in a test. */
export interface ReceiverDeps {
  /** The node `nodeId` of the published `document`, or `null`. */
  readonly readNode: (
    document: DefiningDocument,
    nodeId: string,
    locale: string | undefined
  ) => Promise<BlockNode | null>;
  /** The provider registered under `id`. */
  readonly provider: (id: string) => FormProvider | undefined;
  /** The plugin's limiter; absent, every send is refused. */
  readonly limits: Pick<PluginLimiter, "reserve" | "clientKey"> | undefined;
  /** Pass a simple form's checked answers on to its address. */
  readonly deliver: (
    address: string,
    answers: readonly CheckedAnswer[]
  ) => Promise<Delivery>;
  /**
   * Where a page or entry of the site is served, in `locale`, for a block
   * that sends visitors there once a send is accepted; `null` where it is
   * served nowhere. Absent, such a block shows its message instead.
   */
  readonly entryAddress?: (
    collection: string,
    id: string,
    locale: string | undefined,
    /** The same-site path the visitor sent from, in its own language's form. */
    from: string
  ) => Promise<string | null>;
  readonly logger: Pick<PluginContext["logger"], "warn">;
}

/** Receive one post and answer where the visitor goes next. */
export async function receiveFormPost(
  request: Request,
  deps: ReceiverDeps
): Promise<Response> {
  if (crossSite(request.headers)) {
    return plain(403, CROSS_SITE_REFUSAL);
  }
  const named = namedInAddress(request);
  if (named !== null) return receiveNamedPost(request, named, deps);
  const read = await readPost(request, MOST_POST_BYTES);
  if (read.kind === "refused") return plain(read.status, read.message);
  return answerTakenPost(await takeRead(read, request, deps));
}

/** Why a post another site's page made the browser send is refused. */
const CROSS_SITE_REFUSAL = "This form can only be sent from its own site.";

/**
 * Whether a browser marks the post as made by another site's page. A script
 * cannot change the mark; one sent from this site, or with no mark at all,
 * goes on.
 */
function crossSite(headers: Headers): boolean {
  return headers.get("sec-fetch-site") === "cross-site";
}

/**
 * Take a post the page itself received, already parsed by its framework,
 * through every check the receiver's own address applies, in the same
 * order, and say what it came to rather than answering it. The page then
 * draws the outcome: on a refusal, every refused field and the visitor's
 * answers.
 *
 * `entries` are the post's parts as the framework parsed them; `request`
 * carries the headers the checks read (the browser's site mark, the
 * visitor's address). A post past the receiver's caps is refused here as
 * its own address refuses it, whatever the framework already read.
 *
 * @experimental Settles with the page's own form posts.
 */
export async function takeFormEntries(
  entries: Iterable<readonly [string, string | File]>,
  request: Request,
  deps: ReceiverDeps
): Promise<TakenPost | RefusedPost> {
  if (crossSite(request.headers)) {
    return { kind: "refused", status: 403, message: CROSS_SITE_REFUSAL };
  }
  const read = readEntries([...entries], MOST_POST_BYTES);
  if (read.kind === "refused") return read;
  return takeRead(read, request, deps);
}

/**
 * A post the page itself took, as the page draws it: refused, with every
 * refused field and the answers to draw again; or where the visitor goes,
 * exactly where the receiver's own address would send them. A post turned
 * away before it was read goes back to its form's error message.
 *
 * @experimental Settles with the page's own form posts.
 */
export async function takePagePost(
  entries: readonly (readonly [string, string | File])[],
  request: Request,
  deps: ReceiverDeps
): Promise<FormPostTaken> {
  const taken = await takeFormEntries(entries, request, deps);
  if (taken.kind === "refused") {
    const named = new Map<string, string[]>();
    for (const [name, value] of entries) {
      if (typeof value === "string") named.set(name, [value]);
    }
    return goTo({
      kind: "taken",
      ...answersTo(named),
      outcome: { kind: "error" },
    });
  }
  const { outcome } = taken;
  if (outcome.kind !== "invalid") return goTo(taken);
  return {
    kind: "refused",
    refused: outcome.refused,
    answers: Object.fromEntries(outcome.answers),
  };
}

/**
 * Where the receiver's own answer to `taken` sends the visitor, and whether
 * the send was accepted, so the form sends its event before going on. A spam
 * trap's post is answered as accepted, as everywhere else.
 */
function goTo(taken: TakenPost): FormPostTaken {
  return {
    kind: "go",
    location: answerTakenPost(taken).headers.get("location") ?? "/",
    ...(taken.outcome.kind === "sent" ? { sent: true as const } : {}),
  };
}

/** A post refused before any of it was taken, and why. */
export interface RefusedPost {
  readonly kind: "refused";
  readonly status: number;
  readonly message: string;
}

/**
 * One field a send was refused for: its place among the fields the form
 * draws, its name, and why. The page draws the same shape.
 */
export type RefusedAnswer = FormRefusedAnswer;

/** What a send came to, before the visitor is answered. */
export type TakenOutcome =
  | {
      readonly kind: "sent";
      /**
       * Where the visitor goes instead of the form's own message: a page
       * the block or the form names. Absent, the form says it was sent.
       */
      readonly page?: string;
    }
  | {
      readonly kind: "invalid";
      /** Every refused field the form draws a reason beside, in drawn order. */
      readonly refused: readonly RefusedAnswer[];
      /**
       * What the visitor sent for each field the form draws a control for
       * that can be filled again: never a hidden field's or a file's.
       */
      readonly answers: ReadonlyMap<string, readonly string[]>;
    }
  | { readonly kind: "closed" }
  | { readonly kind: "error"; readonly retryAfter?: number };

/** A send taken, the way back to its form, and what it came to. */
export interface TakenPost {
  readonly kind: "taken";
  /** The same-site path the visitor came from and goes back to. */
  readonly back: string;
  /** The form's fragment stem, or `null` without a usable node id. */
  readonly anchor: string | null;
  readonly outcome: TakenOutcome;
}

/**
 * Take a post read whole: the spam trap, the send limit, the form it names,
 * then the send itself. Shared by the receiver's own address and the page's.
 */
async function takeRead(
  read: ReadWhole,
  request: Request,
  deps: ReceiverDeps
): Promise<TakenPost> {
  const post = read.fields;
  const { back, anchor } = answersTo(post);
  const taken = (outcome: TakenOutcome): TakenPost => ({
    kind: "taken",
    back,
    anchor,
    outcome,
  });

  // First, and answered as a success: a bot told it was refused would try
  // another way in.
  const screened = screen(read);
  if (screened !== null) return taken(screened);

  const limited = await reserveSend(request, deps);
  if (limited !== null) return taken({ kind: "error", ...limited });

  const form = anchor === null ? null : await namedForm(post, deps);
  if (form === null) return taken({ kind: "error" });

  return taken(
    await sendForm({
      node: form.node,
      answers: answersOf(post),
      files: read.files,
      back,
      locale: form.locale,
      request,
      deps,
    })
  );
}

/**
 * The receiver's own answer to a taken post: a `303` back to the form, the
 * outcome in the fragment, and for a refusal the first refused field's
 * place; or a `303` to the page a send goes to.
 *
 * Exported for the page entry's own suite, which answers each post the page
 * takes as the receiver's address answers it and runs every receiver test
 * through it.
 *
 * @experimental Settles with the page's own form posts.
 */
// fallow-ignore-next-line unused-export
export function answerTakenPost({
  back,
  anchor,
  outcome,
}: TakenPost): Response {
  switch (outcome.kind) {
    case "sent":
      return outcome.page === undefined
        ? redirect(back, anchor, "sent")
        : redirect(outcome.page, null, "sent");
    case "invalid":
      return redirect(
        back,
        anchor,
        "invalid",
        undefined,
        outcome.refused[0]?.field
      );
    case "closed":
      return redirect(back, anchor, "closed");
    default:
      return redirect(back, anchor, "error", outcome.retryAfter);
  }
}

/**
 * Where a post's answers send the visitor: the same-site path it came from,
 * and the form's fragment stem.
 */
function answersTo(fields: Map<string, string[]>): {
  readonly back: string;
  readonly anchor: string | null;
} {
  return {
    back: returnPath(fields.get(FORM_POST_FIELDS.returnTo)?.[0]),
    anchor: anchorOf(fields),
  };
}

/** What a post read whole holds. */
type ReadWhole = Extract<ReadPost, { kind: "read" }>;

/**
 * A post answered before its form is asked anything: one with too many
 * fields, or with the spam trap filled, which is answered as a success.
 * `null` for a post that goes on.
 */
function screen(read: ReadWhole): TakenOutcome | null {
  if (read.tooManyFields) return { kind: "error" };
  const trap = read.fields.get(FORM_POST_FIELDS.honeypot) ?? [];
  return trap.some(value => value.trim() !== "") ? { kind: "sent" } : null;
}

/**
 * The form the hidden fields `names` name, read from the published
 * document, upgraded as its page draws it, and the page's language; `null`
 * where they name none that can be read. A document reference that cannot
 * be parsed is refused before any read.
 */
async function namedForm(
  names: ReadonlyMap<string, readonly string[]>,
  deps: ReceiverDeps
): Promise<{ readonly node: BlockNode; readonly locale?: string } | null> {
  const document = parseDefiningDocument(
    names.get(FORM_POST_FIELDS.document)?.[0]
  );
  const nodeId = names.get(FORM_POST_FIELDS.node)?.[0];
  if (document === null || nodeId === undefined) return null;
  const locale = localeOf(names.get(FORM_POST_FIELDS.locale)?.[0]);
  let node: BlockNode | null;
  try {
    node = await deps.readNode(document, nodeId, locale);
  } catch {
    deps.logger.warn("[page-builder] A form's page could not be read.");
    return null;
  }
  if (node === null || node.type !== FORM_BLOCK.name) return null;
  const current = upgraded(node);
  if (current === null) return null;
  return locale === undefined ? { node: current } : { node: current, locale };
}

/**
 * The form a post carrying files names in its address, as the Form block
 * draws such a form's `action`: the query holds the hidden fields a post
 * holds in its body. `null` for a post that names none there, or is not
 * multipart, which is read as every other post is.
 */
function namedInAddress(request: Request): Map<string, string[]> | null {
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!type.startsWith("multipart/form-data")) return null;
  let query: URLSearchParams;
  try {
    query = new URL(request.url).searchParams;
  } catch {
    return null;
  }
  if (
    !query.has(FORM_POST_FIELDS.document) ||
    !query.has(FORM_POST_FIELDS.node)
  )
    return null;
  const named = new Map<string, string[]>();
  for (const name of Object.values(BLOCK_POST_FIELDS)) {
    const value = query.get(name);
    if (value !== null) named.set(name, [value]);
  }
  return named;
}

/**
 * Receive a post whose form its address names: counted against the send
 * limit, and its form read, before a byte of it is, so its size is capped at
 * what that form's file fields take together. A post over the cap is sent
 * back as refused without being read.
 */
async function receiveNamedPost(
  request: Request,
  named: Map<string, string[]>,
  deps: ReceiverDeps
): Promise<Response> {
  const { back, anchor } = answersTo(named);
  const answer = (outcome: TakenOutcome): Response =>
    answerTakenPost({ kind: "taken", back, anchor, outcome });

  // Counted first, the spam trap's post too: a post carrying files may be
  // large, and none is read for a visitor past the limit.
  const limited = await reserveSend(request, deps);
  if (limited !== null) return answer({ kind: "error", ...limited });

  const form = anchor === null ? null : await namedForm(named, deps);
  if (form === null) return answer({ kind: "error" });
  const picked = pickedForm(form.node);
  const found =
    picked === null ? undefined : await describeFor(picked, form.locale, deps);
  if (found !== undefined && found.kind !== "described") {
    return answer({ kind: found.kind });
  }
  const read = await readPost(
    request,
    MOST_POST_BYTES + fileRoom(found?.description.fields ?? [])
  );
  if (read.kind === "refused") {
    // Too large for its form: the visitor goes back to it, told so.
    return read.status === 413
      ? answer({ kind: "invalid", refused: [], answers: new Map() })
      : plain(read.status, read.message);
  }
  const screened = screen(read);
  if (screened !== null) return answer(screened);

  return answer(
    await sendForm({
      node: form.node,
      answers: answersOf(read.fields),
      files: read.files,
      back,
      locale: form.locale,
      request,
      deps,
      ...(found === undefined ? {} : { described: found }),
    })
  );
}

/**
 * The bytes a form's files may take in one post: each `file` field's
 * largest file times the files it takes. A field stating no size adds
 * nothing. It is an allowance for the whole post, not for each file: the
 * provider checks every file against its own field's limit.
 */
function fileRoom(fields: readonly FormFieldDescription[]): number {
  let room = 0;
  for (const field of fields) {
    if (field.kind !== "file") continue;
    const size = field.maxSize;
    if (size === undefined || !Number.isFinite(size) || size <= 0) continue;
    const count =
      field.maxFiles !== undefined && Number.isFinite(field.maxFiles)
        ? Math.min(
            Math.max(Math.floor(field.maxFiles), 1),
            MOST_FILES_PER_FIELD
          )
        : 1;
    room += Math.floor(size) * count;
  }
  return room;
}

/**
 * Send a post's answers to the form `node` is, and say what it came to: the
 * provider's or the simple form's outcome, and once accepted, the page the
 * block or its form names.
 */
async function sendForm(send: {
  readonly node: BlockNode;
  readonly answers: Map<string, string[]>;
  /** The files the post carried, by field name. */
  readonly files: ReadonlyMap<string, readonly File[]>;
  /** The same-site path the visitor came from and goes back to. */
  readonly back: string;
  readonly locale: string | undefined;
  readonly request: Request;
  readonly deps: ReceiverDeps;
  /** The picked form's description, where it was read before the post. */
  readonly described?: Described;
}): Promise<TakenOutcome> {
  const { node, answers, files, back, locale, request, deps } = send;
  const picked = pickedForm(node);
  const chosen = afterSendingChosen(node, picked !== null);
  // Where the block itself sends a visitor once a send is accepted.
  const blockPage = async (): Promise<TakenOutcome> => {
    const href = await blockPageOf(node, locale, back, deps);
    return href === null ? { kind: "sent" } : { kind: "sent", page: href };
  };
  if (picked === null) {
    const sent = await sendSimpleForm(node, answers, deps);
    return sent.kind === "sent" && chosen === "page" ? blockPage() : sent;
  }
  const outcome = await sendToProvider({
    picked,
    answers,
    files,
    locale,
    request,
    deps,
    chosen,
    ...(send.described === undefined ? {} : { described: send.described }),
  });
  if (outcome.kind === "block-page") return blockPage();
  return outcome.kind === "page"
    ? { kind: "sent", page: outcome.href }
    : outcome;
}

/**
 * The form as its page draws it: a node stored at an older version of the
 * block upgraded, as every reader of the page upgrades it, so its answers
 * are checked under the names and settings the visitor was shown. `null`
 * where the upgrade fails, which the page draws as no form.
 */
function upgraded(node: BlockNode): BlockNode | null {
  if (node.version === FORM_BLOCK.version) return node;
  const { doc } = migrateDocument(
    { formatVersion: 1, kind: "page", nodes: [node] },
    {
      get: type =>
        type === FORM_BLOCK.name
          ? {
              version: FORM_BLOCK.version,
              ...(FORM_BLOCK.migrate === undefined
                ? {}
                : { migrate: FORM_BLOCK.migrate }),
            }
          : undefined,
    }
  );
  const [migrated] = doc.nodes;
  return migrated?.version === FORM_BLOCK.version ? migrated : null;
}

/** What a block shows once a send is accepted. */
type AfterSendingChoice = "form" | "message" | "page";

/**
 * What the block chose to show once a send is accepted: the picked form's
 * own setting, its message, or a page it names. Absent or unknown, a
 * provider's form follows its own setting and a simple form shows its
 * message.
 */
function afterSendingChosen(
  node: BlockNode,
  picked: boolean
): AfterSendingChoice {
  const stored: unknown = node.props.afterSending;
  if (stored === "message" || stored === "page") return stored;
  return picked ? "form" : "message";
}

/** A stored prop's text, or `""` where it holds none. */
function storedText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The page a block sends visitors to once a send is accepted, as the
 * author stored it: a page of the site picked by its entry, where the site
 * serves it, or an address the author wrote, on this site or another.
 * `null` where it names none that can be followed, and the block's message
 * shows instead. A bound address is refused, as "Send to" is: where a
 * visitor is sent must be what the author wrote.
 */
async function blockPageOf(
  node: BlockNode,
  locale: string | undefined,
  from: string,
  deps: ReceiverDeps
): Promise<string | null> {
  const collection = storedText(node.props.entryCollection);
  const id = storedText(node.props.entryId);
  if (collection !== "" && id !== "" && deps.entryAddress !== undefined) {
    const served = await deps
      .entryAddress(collection, id, locale, from)
      .catch(() => null);
    const path = sameSitePath(served ?? undefined);
    if (path !== null) return path;
  }
  if (node.bindings?.href !== undefined) return null;
  const href = storedText(node.props.href);
  return authoredPath(href, from) ?? webAddress(href);
}

/** A fragment as an author may name a section of a page. */
const FRAGMENT = /^#[A-Za-z0-9_\-:.]{1,128}$/;

/**
 * A same-site destination an author wrote, its section kept: a path with
 * its fragment, or a fragment alone, on the page the visitor sent from.
 * `null` for anything else.
 */
function authoredPath(raw: string, from: string): string | null {
  const at = raw.indexOf("#");
  const fragment = at === -1 ? "" : raw.slice(at);
  if (fragment !== "" && !FRAGMENT.test(fragment)) return null;
  if (at === 0) return `${from}${fragment}`;
  const path = sameSitePath(at === -1 ? raw : raw.slice(0, at));
  return path === null ? null : `${path}${fragment}`;
}

/** `raw` as an `http` or `https` address an author wrote, or `null`. */
function webAddress(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

/** A post's fields and files, or why it was refused before any was read. */
type ReadPost =
  | {
      readonly kind: "read";
      readonly fields: Map<string, string[]>;
      /** The files it carried, by field name; never an empty file input. */
      readonly files: Map<string, File[]>;
      readonly tooManyFields: boolean;
    }
  | {
      readonly kind: "refused";
      readonly status: number;
      readonly message: string;
    };

/**
 * Read a post's body, capped at `most` bytes, and parse it as the form
 * encodings a browser sends.
 */
async function readPost(request: Request, most: number): Promise<ReadPost> {
  // The media type is compared without case; the header itself is parsed as
  // sent, since a multipart boundary is matched exactly.
  const header = request.headers.get("content-type") ?? "";
  const type = header.toLowerCase();
  const urlencoded = type.startsWith("application/x-www-form-urlencoded");
  if (!urlencoded && !type.startsWith("multipart/form-data")) {
    return refused(415, "Send this form from its page.");
  }
  const bytes = await cappedBody(request, most);
  if (bytes === null) return refused(413, "This form's answers are too long.");
  let entries: [string, string | File][];
  try {
    entries = urlencoded
      ? [...new URLSearchParams(new TextDecoder().decode(bytes))]
      : [
          ...(
            await new Response(bytes, {
              headers: { "content-type": header },
            }).formData()
          ).entries(),
        ];
  } catch {
    return refused(400, "This form's answers could not be read.");
  }
  return entriesRead(entries);
}

/**
 * A post a framework already parsed, refused as the receiver's own address
 * refuses one past its cap: the bytes its names, values and files hold are
 * counted, as the body they came in would have been.
 */
function readEntries(
  entries: readonly (readonly [string, string | File])[],
  most: number
): ReadPost {
  const encoder = new TextEncoder();
  let bytes = 0;
  for (const [name, value] of entries) {
    bytes += encoder.encode(name).byteLength;
    bytes +=
      typeof value === "string" ? encoder.encode(value).byteLength : value.size;
    if (bytes > most) return refused(413, "This form's answers are too long.");
  }
  return entriesRead(entries);
}

/** A post's parts, sorted into its answers and its files. */
function entriesRead(
  entries: readonly (readonly [string, string | File])[]
): ReadPost {
  const fields = new Map<string, string[]>();
  const files = new Map<string, File[]>();
  for (const [name, value] of entries.slice(0, MOST_POST_FIELDS)) {
    if (typeof value === "string") {
      fields.set(name, [...(fields.get(name) ?? []), value]);
    } else if (!leftEmpty(value)) {
      files.set(name, [...(files.get(name) ?? []), value]);
    }
  }
  return {
    kind: "read",
    fields,
    files,
    tooManyFields: entries.length > MOST_POST_FIELDS,
  };
}

/**
 * A file input the visitor left empty, which a browser still sends: a part
 * with no name and no bytes.
 */
function leftEmpty(file: File): boolean {
  return file.name === "" && file.size === 0;
}

function refused(status: number, message: string): ReadPost {
  return { kind: "refused", status, message };
}

/**
 * The body's bytes, or `null` once it runs past `most`. Read in chunks and
 * stopped at the cap, so an oversized body is never held in full, whatever
 * its `Content-Length` claims.
 */
async function cappedBody(
  request: Request,
  most: number
): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > most) return null;
  const reader = request.body?.getReader();
  if (reader === undefined) return new Uint8Array(new ArrayBuffer(0));
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > most) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(new ArrayBuffer(length));
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

/**
 * The path to send the visitor back to: a same-site path as the post names
 * it, without its fragment, or the site's root. A path starting `//` or
 * `/\` would leave the site, and so would anything that is not a path.
 */
function returnPath(raw: string | undefined): string {
  return sameSitePath(raw) ?? "/";
}

/** `raw` as a path of this site, without its fragment, or `null` when it is not one. */
function sameSitePath(raw: string | undefined): string | null {
  if (raw === undefined || !raw.startsWith("/")) return null;
  if (raw.startsWith("//") || hasUnsafeCharacter(raw)) return null;
  const base = "https://site.invalid";
  try {
    const url = new URL(raw, base);
    if (url.origin !== base) return null;
    // Judged again once normalized: `/a/..//elsewhere` normalizes to
    // `//elsewhere`, which a browser reads as another host.
    const path = `${url.pathname}${url.search}`;
    return path.startsWith("//") ? null : path;
  } catch {
    return null;
  }
}

/**
 * Whether `raw` holds a backslash, which a browser reads as `/`, or a control
 * character, which it drops: either can turn a path into another host.
 */
function hasUnsafeCharacter(raw: string): boolean {
  for (const character of raw) {
    const code = character.charCodeAt(0);
    if (character === "\\" || code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * The fragment's stem, `form-<node>` or `form-<node>-<item>`, as the block
 * names the copy it drew; `null` without a usable node id. An item is the
 * copy's position among its list's entries, after those of the lists around
 * it (`3`, `0-3`).
 */
function anchorOf(post: Map<string, string[]>): string | null {
  const node = post.get(FORM_POST_FIELDS.node)?.[0];
  if (node === undefined || !/^[A-Za-z0-9_-]{1,128}$/.test(node)) return null;
  const item = post.get(FORM_POST_FIELDS.item)?.[0];
  return item !== undefined && /^\d{1,4}(?:-\d{1,4}){0,7}$/.test(item)
    ? `form-${node}-${item}`
    : `form-${node}`;
}

/** A language code as a post names it, or `undefined` for the default. */
function localeOf(raw: string | undefined): string | undefined {
  return raw !== undefined &&
    /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,3}$/.test(raw)
    ? raw
    : undefined;
}

/** The visitor's answers: every field but the receiver's own. */
function answersOf(post: Map<string, string[]>): Map<string, string[]> {
  const reserved = new Set<string>(Object.values(FORM_POST_FIELDS));
  return new Map([...post].filter(([name]) => !reserved.has(name)));
}

/**
 * Count this send against the visitor's address. `null` when it may go on;
 * otherwise how long until it may, in seconds, where that is known.
 */
async function reserveSend(
  request: Request,
  deps: ReceiverDeps
): Promise<{ retryAfter?: number } | null> {
  const { limits } = deps;
  // Refused rather than sent unlimited: no limiter means a boot that went
  // wrong, and a limit that fails open is no limit.
  if (limits === undefined) return {};
  try {
    const reservation = await limits.reserve([
      {
        rule: FORM_SEND_RULE,
        // With the address unreadable (`trustProxy` off), every visitor
        // shares one allowance, as a plugin route's own limit does.
        key: limits.clientKey(request) ?? UNRESOLVED_ADDRESS,
      },
    ]);
    if (reservation.status === "admitted") return null;
    if (reservation.status === "refused") {
      return {
        retryAfter: Math.max(1, Math.ceil(reservation.retryAfterMs / 1000)),
      };
    }
  } catch {
    // Answered below, as a store that did not answer.
  }
  deps.logger.warn("[page-builder] The form send limit could not be checked.");
  return {};
}

/** A provider form a block picked: the provider's id and its reference. */
interface PickedForm {
  readonly provider: string;
  readonly ref: string;
}

/** The provider form `node` picked, or `null` for the block's own fields. */
function pickedForm(node: BlockNode): PickedForm | null {
  const form: unknown = node.props.form;
  if (typeof form !== "object" || form === null) return null;
  const { provider, ref } = form as Record<string, unknown>;
  if (typeof provider !== "string" || provider === SIMPLE_FORM_PROVIDER) {
    return null;
  }
  return { provider, ref: typeof ref === "string" ? ref : "" };
}

/**
 * Every one of `fields`, in the order they are drawn, that `issues` name and
 * the page draws a reason beside, with its place among all of them and the
 * first reason given for it. A hidden field draws no reason, so naming it
 * would show nothing at all.
 */
function refusedInOrder(
  fields: readonly { readonly name: string; readonly kind: string }[],
  issues: readonly { readonly field: string; readonly message: string }[]
): RefusedAnswer[] {
  const reasons = new Map<string, string>();
  for (const issue of issues) {
    if (!reasons.has(issue.field)) reasons.set(issue.field, issue.message);
  }
  return fields.flatMap((field, index) => {
    const message = reasons.get(field.name);
    return field.kind === "hidden" || message === undefined
      ? []
      : [{ field: index, name: field.name, message }];
  });
}

/**
 * The answers a refused send draws back into its form: those of each field
 * the form draws a control for that can be filled again, a choice's "Other"
 * box among them. Never a hidden field's, which the form's own description
 * fills, nor a file's, which a browser never lets a page choose.
 */
function answersToRedraw(
  fields: readonly FormFieldDescription[],
  answers: Map<string, string[]>
): ReadonlyMap<string, readonly string[]> {
  return describedAnswers(
    fields.filter(field => field.kind !== "hidden" && field.kind !== "file"),
    answers
  );
}

/** A refusal of `answers` for `issues`, as the form draws it. */
function refusal(
  fields: readonly FormFieldDescription[],
  issues: readonly { readonly field: string; readonly message: string }[],
  answers: Map<string, string[]>
): TakenOutcome {
  return {
    kind: "invalid",
    refused: refusedInOrder(fields, issues),
    answers: answersToRedraw(fields, answers),
  };
}

/**
 * A provider send's outcome: an outcome to show, a page to go to, or the
 * page the block itself names.
 */
type ProviderOutcome =
  | TakenOutcome
  | { readonly kind: "page"; readonly href: string }
  | { readonly kind: "block-page" };

/** A picked form's provider and its public description. */
interface Described {
  readonly kind: "described";
  readonly provider: FormProvider;
  readonly description: FormDescription;
}

/**
 * The public description of a form the block picked, with its provider; or
 * the outcome to show where there is none to send to: not installed, closed,
 * gone, or failing.
 */
async function describeFor(
  picked: PickedForm,
  locale: string | undefined,
  deps: ReceiverDeps
): Promise<Described | { readonly kind: "closed" | "error" }> {
  const provider = deps.provider(picked.provider);
  if (provider === undefined) return { kind: "error" };
  try {
    const described = await provider.describe(picked.ref, {
      access: { as: "public" },
      ...(locale === undefined ? {} : { locale }),
    });
    if ("unavailable" in described) {
      return {
        kind: described.unavailable === "closed" ? "closed" : "error",
      };
    }
    return { kind: "described", provider, description: described };
  } catch {
    deps.logger.warn("[page-builder] A form provider failed to take a send.", {
      provider: provider.id,
    });
    return { kind: "error" };
  }
}

/** The files of the form's own `file` fields, every other name trimmed. */
function describedFiles(
  fields: readonly FormFieldDescription[],
  files: ReadonlyMap<string, readonly File[]>
): FormPost["files"] {
  const kept = new Map<string, readonly File[]>();
  for (const field of fields) {
    const sent = files.get(field.name);
    if (field.kind === "file" && sent !== undefined && sent.length > 0) {
      kept.set(field.name, sent);
    }
  }
  return kept.size === 0 ? undefined : kept;
}

/**
 * Hand a post to the provider of a form the block picked. The provider's
 * public description is read first, so only the fields it describes reach
 * it and a form it no longer offers is refused before it is asked to take
 * anything.
 */
async function sendToProvider(send: {
  readonly picked: PickedForm;
  readonly answers: Map<string, string[]>;
  readonly files: ReadonlyMap<string, readonly File[]>;
  readonly locale: string | undefined;
  readonly request: Request;
  readonly deps: ReceiverDeps;
  readonly chosen: AfterSendingChoice;
  /** Read already, before the post was. */
  readonly described?: Described;
}): Promise<ProviderOutcome> {
  const { picked, answers, files, locale, request, deps, chosen } = send;
  const found = send.described ?? (await describeFor(picked, locale, deps));
  if (found.kind !== "described") return found;
  const { provider, description } = found;
  let result: FormAcceptResult;
  try {
    const sentFiles = describedFiles(description.fields, files);
    result = await provider.accept(picked.ref, {
      answers: describedAnswers(description.fields, answers),
      ...(sentFiles === undefined ? {} : { files: sentFiles }),
      ...(locale === undefined ? {} : { locale }),
      request,
    });
  } catch {
    deps.logger.warn("[page-builder] A form provider failed to take a send.", {
      provider: provider.id,
    });
    return { kind: "error" };
  }
  switch (result.kind) {
    case "sent":
      // The block's own choice comes first. Without one, the provider's
      // answer overrides the form's own setting, and the form's own applies.
      if (chosen === "message") return { kind: "sent" };
      if (chosen === "page") return { kind: "block-page" };
      return afterSending(result.afterSending ?? description.afterSending);
    case "invalid":
      return refusal(description.fields, result.issues, answers);
    case "closed":
      return { kind: "closed" };
    default:
      return { kind: "error" };
  }
}

/** Where an accepted send goes: the page a provider named, if it is this site's. */
function afterSending(after: FormAfterSending | undefined): ProviderOutcome {
  if (after?.kind !== "page") return { kind: "sent" };
  const href = sameSitePath(after.href);
  // A page that is not one of this site's is shown as the message instead,
  // never followed off the site.
  return href === null ? { kind: "sent" } : { kind: "page", href };
}

/**
 * Check a simple form's answers against its own fields and pass them on to
 * its "Send to" address.
 */
async function sendSimpleForm(
  node: BlockNode,
  answers: Map<string, string[]>,
  deps: ReceiverDeps
): Promise<TakenOutcome> {
  const address = sendTo(node);
  if (address === null) return { kind: "error" };
  // Checked against the description the block draws its controls from, so
  // the rules the browser applied are the rules checked here.
  const fields = formFieldDrawings(node.props);
  const checked = checkAnswers(fields, answers);
  if (!checked.ok) return refusal(fields, checked.issues, answers);
  const delivery = await deps.deliver(address, checked.answers);
  if (delivery.ok) return { kind: "sent" };
  deps.logger.warn(
    "[page-builder] A simple form's answers were not passed on.",
    {
      reason: delivery.reason,
      ...(delivery.status === undefined ? {} : { status: delivery.status }),
      host: hostOf(address),
    }
  );
  return { kind: "error" };
}

/**
 * Where a simple form's answers go: the block's stored "Send to", or `null`
 * when it has none. A bound address is refused rather than resolved: what a
 * binding gives is page data, and where answers go must be what the author
 * wrote.
 */
function sendTo(node: BlockNode): string | null {
  if (node.bindings?.action !== undefined) return null;
  const action: unknown = node.props.action;
  return typeof action === "string" && action.trim() !== ""
    ? action.trim()
    : null;
}

/** An address's host alone, for a log line; never its path. */
function hostOf(address: string): string | null {
  try {
    return new URL(address).host;
  } catch {
    return null;
  }
}

/**
 * A `303` to `path`, with the outcome in its fragment, and for a refusal
 * naming a field, that field's place among those the form draws
 * (`#form-<id>-invalid-<n>`): the page shows why beside it, by a `:target`
 * rule, with no script. A path of the app's own is one its routes name, so
 * it is sent under the app's base path, where the browser reaches it.
 */
function redirect(
  path: string,
  anchor: string | null,
  outcome: FormOutcome,
  retryAfter?: number,
  field?: number
): Response {
  const served = servedUnderBase(path);
  const fragment = field === undefined ? outcome : `${outcome}-${field}`;
  const headers = new Headers({
    location: anchor === null ? served : `${served}#${anchor}-${fragment}`,
    "cache-control": "no-store",
  });
  if (retryAfter !== undefined) headers.set("retry-after", String(retryAfter));
  return new Response(null, { status: 303, headers });
}

/** A plain-text refusal, for a post with no usable way back. */
function plain(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
