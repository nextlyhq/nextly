/**
 * The editor's two form routes: the forms a Form block's "Form: <pick a
 * form>" lists, and one picked form as the canvas draws it.
 *
 * **Read as the person editing, and only so.** Each provider is asked with
 * that person's access (`{ as: "user" }`), so it lists and describes what
 * they may see and nothing else; the page builder adds no read of its own.
 * Whether a picked form is a draft or closed is the provider's answer, from
 * that one form as it describes it to the author and to a visitor: never
 * from listing every form, which would read a whole collection per picked
 * form.
 *
 * **Core holds no plugin logic.** These routes name no plugin's collection,
 * field or address: a provider's label, its forms and each form's admin
 * address (`editHref`) are the provider's, passed on as it gave them.
 *
 * @module forms/editor-forms-route
 */
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import type {
  FormAccess,
  FormDescription,
  FormFieldDescription,
  FormFieldOption,
  FormListing,
  FormOtherChoice,
  FormProvider,
  FormWords,
} from "@nextlyhq/plugin-sdk/blocks";
import { respondList } from "nextly";
import { z } from "nextly/zod";

import { ENTRIES_LOCALE_MAX } from "../entries-contract";
import { optionalText, parseRouteQuery } from "../route-query";

import {
  EDITOR_FORM_PARAMS,
  EDITOR_FORM_ROUTE_PATH,
  EDITOR_FORMS_ROUTE_PATH,
  type EditorFormProvider,
  type EditorFormResponse,
  type EditorFormsResponse,
} from "./editor-forms-contract";
import type { FormProviders } from "./providers";

/** What a picked form's reference may be, as a URL carries it. */
const EDITOR_FORM_QUERY = z.object({
  [EDITOR_FORM_PARAMS.provider]: z.string().min(1).max(64),
  [EDITOR_FORM_PARAMS.ref]: z.string().min(1).max(200),
  [EDITOR_FORM_PARAMS.locale]: optionalText(ENTRIES_LOCALE_MAX),
});

/** The person editing, as a provider reads a form for them. */
export function authorAccess(
  ctx: Pick<PluginRouteContext, "user" | "authenticatedScope">
): FormAccess | undefined {
  if (ctx.user === null) return undefined;
  return {
    as: "user",
    user: ctx.user,
    ...(ctx.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: ctx.authenticatedScope }),
  };
}

/**
 * One form as a provider must list it. A provider's answer is outside input,
 * so each entry is parsed here and one that doesn't read as a form is left
 * out, never handed to the editor to draw.
 */
const FORM_LISTING = z.object({
  ref: z.string().min(1).max(200),
  title: z.string().max(500),
  state: z.enum(["draft", "published", "closed"]),
  editHref: z.string().max(2048).optional(),
});

/** The entries of `listed` that read as forms, in the provider's order. */
function parsedListings(listed: unknown): FormListing[] {
  if (!Array.isArray(listed)) return [];
  return listed.flatMap(entry => {
    const read = FORM_LISTING.safeParse(entry);
    return read.success ? [read.data] : [];
  });
}

/**
 * A provider's description of one form, as the canvas draws it. Outside
 * input like a listing: one that doesn't read as a form is refused before
 * the editor is handed it, and the route answers that the form couldn't be
 * read rather than draw something broken.
 */
/**
 * One choice of a field, as the canvas draws it: its words, its second line,
 * and its picture. A picture it cannot read is left out, so the choice draws
 * its label alone rather than the form being refused.
 */
const FORM_OPTION_DRAWING = z.object({
  value: z.string().max(500),
  label: z.string().max(500),
  description: z.string().max(2000).optional().catch(undefined),
  image: z.string().min(1).max(200).optional().catch(undefined),
  icon: z.string().min(1).max(200).optional().catch(undefined),
  keepInPlace: z.boolean().optional().catch(undefined),
} satisfies Record<keyof FormFieldOption, z.ZodType>);

/** A choice field's "Other" choice, as the canvas draws it. */
const FORM_OTHER_DRAWING = z.object({
  label: z.string().max(500),
  placeholder: z.string().max(500).optional(),
  value: z.string().min(1).max(500),
  textName: z.string().min(1).max(200),
  maxLength: z.number().int().positive().optional().catch(undefined),
} satisfies Record<keyof FormOtherChoice, z.ZodType>);

/**
 * One field as the canvas draws it: every property a provider can describe
 * has a rule here, which the compiler holds to the description type, so a
 * picked form draws on the canvas as on its page. A property it cannot read
 * that only dresses the field is left out, rather than the form refused.
 */
const FORM_FIELD_DRAWING = z.object({
  name: z.string().min(1).max(200),
  label: z.string().max(500),
  kind: z.enum([
    "text",
    "email",
    "tel",
    "number",
    "url",
    "date",
    "time",
    "textarea",
    "select",
    "checkbox",
    "radio",
    "file",
    "hidden",
  ]),
  required: z.boolean().optional(),
  help: z.string().max(2000).optional(),
  placeholder: z.string().max(500).optional(),
  defaultValue: z
    .union([
      z.string().max(5000),
      z.array(z.string().max(500)).max(500),
      z.boolean(),
    ])
    .optional()
    .catch(undefined),
  startEmpty: z.boolean().optional().catch(undefined),
  options: z.array(FORM_OPTION_DRAWING).max(500).optional(),
  layout: z
    .enum(["list", "2-columns", "3-columns", "inline"])
    .optional()
    .catch(undefined),
  other: FORM_OTHER_DRAWING.optional().catch(undefined),
  shuffle: z.boolean().optional().catch(undefined),
  accept: z.string().max(500).optional(),
  maxSize: z.number().optional().catch(undefined),
  maxFiles: z.number().optional().catch(undefined),
  min: z.number().optional(),
  max: z.number().optional(),
  pattern: z.string().max(2000).optional(),
  provider: z.record(z.string(), z.string()).optional(),
  // The room a provider's script draws in beside a hidden field. The canvas
  // runs no provider script, so it only draws the room empty; one it cannot
  // read is left out.
  scriptRoom: z.boolean().optional().catch(undefined),
  // Why the field may be refused; one that can't be read is left out, and
  // the form's own words stand in.
  refusal: z.string().max(500).optional().catch(undefined),
  // A field's share of its row. One the canvas cannot read is left out, so
  // the field draws full width rather than the whole form being refused.
  width: z
    .enum(["25%", "33%", "50%", "66%", "75%", "100%"])
    .optional()
    .catch(undefined),
} satisfies Record<keyof FormFieldDescription, z.ZodType>);

const FORM_DRAWING = z.object({
  ref: z.string().min(1).max(200),
  title: z.string().max(500),
  fields: z.array(FORM_FIELD_DRAWING).max(500),
  submitText: z.string().max(200),
  afterSending: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("message"), message: z.string().max(5000) }),
    z.object({ kind: z.literal("page"), href: z.string().max(2048) }),
  ]),
  encoding: z.enum(["urlencoded", "multipart"]),
  script: z
    .object({ module: z.string().max(2048), reason: z.string().max(500) })
    .optional(),
  // The words the block writes itself, in the form's language. Words that
  // can't be read are left out, and the block draws its English ones.
  words: z
    .object({
      choose: z.string().max(500).optional(),
      required: z.string().max(500).optional(),
      requiredNote: z.string().max(500).optional(),
      sent: z.string().max(2000).optional(),
      invalid: z.string().max(2000).optional(),
      closed: z.string().max(2000).optional(),
      error: z.string().max(2000).optional(),
      refused: z.string().max(500).optional(),
    } satisfies Record<keyof FormWords, z.ZodType>)
    .optional()
    .catch(undefined),
});

/** `drawing` as the canvas may draw it; throws where it doesn't read as one. */
function drawingOf(drawing: unknown): FormDescription {
  const read = FORM_DRAWING.safeParse(drawing);
  if (!read.success) {
    throw new Error("The provider's description doesn't read as a form.");
  }
  return read.data;
}

/** One provider's forms for `access`; none where its listing fails. */
async function providerForms(
  provider: FormProvider,
  access: FormAccess
): Promise<EditorFormProvider> {
  let forms: readonly FormListing[] = [];
  try {
    forms = parsedListings(await provider.list(access));
  } catch {
    // One provider failing leaves the others, and says it is installed.
  }
  return { id: provider.id, label: provider.label, forms };
}

/**
 * Every provider the site has, each with the forms `access` may pick. With
 * no one to read as, none: a provider is never asked as nobody.
 */
export async function listEditorForms(
  providers: Pick<FormProviders, "all">,
  access: FormAccess | undefined
): Promise<EditorFormsResponse> {
  if (access === undefined) return { providers: [] };
  return {
    providers: await Promise.all(
      providers.all().map(provider => providerForms(provider, access))
    ),
  };
}

/** Which form to describe, and in which language. */
export interface EditorFormQuery {
  readonly provider: string;
  readonly ref: string;
  readonly locale?: string;
}

/**
 * One picked form, as its author sees it on the canvas: drawn, with whether
 * it is a draft; closed, with what a visitor reads instead; or missing.
 *
 * Two reads of that form alone. The author's says whether it is there for
 * them; a visitor's, which a provider answers for published, open forms
 * only, tells the rest: drawn for a visitor is published, closed is closed
 * with the words they read, and none at all, where the author has one, is
 * a draft.
 */
export async function describeEditorForm(
  providers: Pick<FormProviders, "get">,
  query: EditorFormQuery,
  access: FormAccess | undefined
): Promise<EditorFormResponse> {
  const provider = providers.get(query.provider);
  if (provider === undefined || access === undefined) {
    return { state: "missing" };
  }
  const locale = query.locale === undefined ? {} : { locale: query.locale };
  const asAuthor = await provider.describe(query.ref, { access, ...locale });
  if ("unavailable" in asAuthor) {
    return asAuthor.unavailable === "closed"
      ? closed(asAuthor.message)
      : { state: "missing" };
  }
  // Closed now, by its setting or by a limit only its page counts: what a
  // visitor is shown decides, with the words they read.
  const asVisitor = await provider.describe(query.ref, {
    access: { as: "public" },
    ...locale,
  });
  // Parsed once here, the one boundary both answers below hand on.
  const drawing = drawingOf(asAuthor);
  if (!("unavailable" in asVisitor)) {
    return { state: "published", drawing };
  }
  return asVisitor.unavailable === "closed"
    ? closed(asVisitor.message)
    : { state: "draft", drawing };
}

/** A closed form's answer, with a visitor's words where it has some. */
function closed(message: string | undefined): EditorFormResponse {
  return message === undefined
    ? { state: "closed" }
    : { state: "closed", message };
}

/** A route as the plugin declares it. */
interface EditorFormsRoute {
  readonly method: "GET";
  readonly path: string;
  readonly checksAccess: true;
  readonly handler: (
    req: Request,
    ctx: PluginRouteContext
  ) => Promise<Response>;
}

/**
 * The two routes. Authenticated, with no permission of their own: each
 * provider is asked as the caller, so its own access rules judge them.
 */
export function editorFormsRoutes(providers: FormProviders): {
  readonly list: EditorFormsRoute;
  readonly describe: EditorFormsRoute;
} {
  return {
    list: {
      method: "GET",
      path: EDITOR_FORMS_ROUTE_PATH,
      checksAccess: true, // Each provider reads as the caller.
      // The canonical list envelope, `{ items, meta }`: one provider per item.
      handler: async (_req, ctx) => {
        const { providers: listed } = await listEditorForms(
          providers,
          authorAccess(ctx)
        );
        return respondList([...listed], {
          total: listed.length,
          page: 1,
          limit: Math.max(listed.length, 1),
          totalPages: 1,
          hasNext: false,
          hasPrev: false,
        });
      },
    },
    describe: {
      method: "GET",
      path: EDITOR_FORM_ROUTE_PATH,
      checksAccess: true, // The provider reads as the caller.
      handler: async (req, ctx) => {
        const query = parseRouteQuery(
          req.url,
          Object.values(EDITOR_FORM_PARAMS),
          EDITOR_FORM_QUERY,
          "editor form route"
        );
        try {
          return Response.json(
            await describeEditorForm(providers, query, authorAccess(ctx))
          );
        } catch {
          // A provider that fails is not a deleted form: the canvas says
          // nothing rather than something untrue.
          return Response.json(
            { error: "The form could not be read." },
            { status: 502 }
          );
        }
      },
    },
  };
}
