/**
 * The `blocks` field type, contributed by the plugin that can deliver it.
 *
 * Core used to ship this as a built-in: a JSON column and a read-only summary,
 * with no editor unless this plugin was installed. It is declared here instead,
 * so a field type exists exactly where the code that makes it work does, and
 * core carries no dependency on the document engine.
 *
 * Every seam a built-in had is stated here rather than assumed:
 * value rules through `validate`, declaration rules through `validateOptions`,
 * the empty document through `emptyValue`, and the generated types through
 * `codegen`.
 *
 * @module fields/blocksField
 */

import {
  CONDITION_ISSUE_CODES,
  DOCUMENT_FORMAT_VERSION,
  DOCUMENT_KINDS,
  LIST_ISSUE_CODES,
  type BlockDocument,
  type BlockRegistryReader,
  type BreakpointSet,
  type IssueCode,
  type PageEditDefinitions,
} from "@nextlyhq/blocks-engine";
import type {
  PluginFieldInstance,
  PluginFieldIssue,
  PluginFieldType,
  PluginFieldValidateArgs,
  PluginFieldValidationResult,
} from "@nextlyhq/plugin-sdk";

import {
  acceptedForms,
  lockTargetOf,
  openRemovalFor,
  type OpenRemovalReader,
} from "../breakpoint-removal/lock-acceptance";
import { pageCodeOf } from "../site-code/page-code";
import { siteBreakpoints } from "../site-style";

import { storedFormsFor, type StoredForms } from "./added-undefined-ids";
import { newBindingIssues } from "./binding-judgement";
import {
  compositionIssues,
  documentOf,
  type CompositionSetup,
} from "./blocks-composition";
import { emptyBlockDocument } from "./blocks-document";
import type { BlocksFieldOptions } from "./blocks-options";
import { blocksOptionsOf, DEFAULT_ACCEPTED_KINDS } from "./blocks-options";
import { BLOCKS_TYPE } from "./blocks-type";
import { TEXT_TOO_LONG, validateBlocksValue } from "./blocks-validator";
import { newBreakpointIssues } from "./breakpoint-reference-judgement";
import { newClassReferenceIssues } from "./class-reference-judgement";
import { customCssHeldBy, customCssIssues } from "./custom-css-judgement";
import { newEntryContentIssues } from "./entry-content-judgement";
import {
  judgesLayersLocks,
  layersLockIssues,
  withLockIssues,
} from "./layers-lock-judgement";
import { newConditionIssues, newListQueryIssues } from "./list-query-judgement";
import {
  changedFormsBaseline,
  pageCodeIssues,
  type PageCodeJudgeDeps,
} from "./page-code-judgement";
import { roleRightIssues } from "./role-rights-judgement";
import { newTokenReferenceIssues } from "./token-reference-judgement";

/** The engine's issue for a child of a contentOnly slot changed besides content. */
const CONTENT_ONLY_BREAK: IssueCode = "locked-slot-content-only";

/**
 * The engine's placement-rule issues. A stored page may already hold one, and
 * a write that leaves it where it was must still save, so finding one reads
 * the stored page to tell an old break from a new one.
 */
const PLACEMENT_BREAKS: ReadonlySet<string> = new Set<IssueCode>([
  "wrong-parent",
  "not-allowed-in-slot",
  "restricted-at-root",
  "undeclared-slot",
  "holds-no-blocks",
  "phrasing-only",
  "content-model",
]);

/**
 * The engine's issues a stored value may already hold, so finding one reads
 * the stored forms to tell an old one, kept with a warning, from a new one: the
 * placement breaks, and two of a component's variants sharing a name from
 * before names had to differ.
 */
const STORED_MAY_HOLD: ReadonlySet<string> = new Set<string>([
  ...PLACEMENT_BREAKS,
  "variant-label-clash" satisfies IssueCode,
  // A collection list's query problems: a list stored before its bounds and
  // rows were judged keeps saving with a warning until it is edited.
  ...Object.keys(LIST_ISSUE_CODES),
  // A block's visibility condition problems, alike: a condition stored before
  // operators were judged keeps saving with a warning until it is edited.
  ...Object.keys(CONDITION_ISSUE_CODES),
  // A text over the limit its block declares, stored before the limit was:
  // kept until that text is changed.
  TEXT_TOO_LONG,
]);

// The field type id, kept where the admin bundle can read it alone.
export { BLOCKS_TYPE };

/**
 * The control the entry form renders for a blocks field: a summary of the
 * stored document, and the way in to the editor that changes it.
 */
export const BLOCKS_FIELD_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#BlocksField";

/** The policy a field declares, in the loosest shape worth reading. */
/**
 * `read`, asked at most once: every caller shares the first call's answer,
 * so the checks judging one write see one read. Nothing when there is no
 * `read`. Exported for the same checks made again inside the write's
 * transaction (`composition-rejudge`), which share their reads the same way.
 */
export function onceAsked<T>(read: () => Promise<T>): () => Promise<T>;
export function onceAsked<T>(
  read: (() => Promise<T>) | undefined
): (() => Promise<T>) | undefined;
export function onceAsked<T>(
  read: (() => Promise<T>) | undefined
): (() => Promise<T>) | undefined {
  if (read === undefined) return undefined;
  let answer: Promise<T> | undefined;
  return () => (answer ??= read());
}

/**
 * The site's block registry the field was built with. A field built without
 * one (a host using the field type on its own) refuses to judge a document
 * rather than judging it against no blocks: an empty registry silently
 * refuses nothing.
 */
function siteBlocksOf(
  blocks: BlockRegistryReader | undefined
): BlockRegistryReader {
  if (blocks === undefined) {
    throw new Error(
      "[page-builder] the site's block registry is not installed"
    );
  }
  return blocks;
}

function policyOf(field: PluginFieldInstance): BlocksFieldOptions {
  // Delegated rather than repeated. The admin editor asks the same question of
  // the same declaration, and a field validated under one reading and edited
  // under another is how an editor seeds a document its own field rejects.
  return blocksOptionsOf(field);
}

/**
 * A blocks value judged by the document's own rules: the engine's structure
 * and placement rules, the field's policy, and the composed page.
 *
 * A placement or `contentOnly` break, or a variant name clash, the stored
 * document already held is kept with a warning rather than refused, so the
 * stored forms are read only once such a break is found.
 */
function judgedByRules(
  value: unknown,
  args: PluginFieldValidateArgs,
  breakpoints: BreakpointSet | undefined,
  composition: (() => CompositionSetup | undefined) | undefined,
  blocks: BlockRegistryReader | undefined
): PluginFieldValidationResult | Promise<PluginFieldValidationResult> {
  const judge = (stored?: readonly BlockDocument[]) =>
    validateBlocksValue(
      value,
      args.path,
      typeof args.field.label === "string" ? args.field.label : args.path,
      policyOf(args.field),
      siteBlocksOf(blocks),
      // The set this factory was built with; the built-in screen sizes
      // otherwise, as the canvas draws them (a breakpoint reference warns).
      breakpoints ?? siteBreakpoints(),
      stored,
      // The caps the site's pages are drawn under, as the other checks of
      // this write read them. Read without waiting, so a value judged with
      // no site set up is still answered at once, under the engine's
      // defaults.
      composition?.()?.limits
    );
  // Composed only once the document is well formed: the composition walks
  // the tree the rules above vouched for, and a malformed one would report
  // the shape problem a second time in the composition's words.
  //
  // Answered synchronously wherever there is nothing to compose — no store
  // installed, or no entry write to read the library through — so a caller
  // judging a value on its own gets the answer it always got.
  const composed = () => {
    const setup = composition?.();
    if (setup === undefined || args.write === undefined) return true;
    return compositionIssues(value, args, setup).then(found =>
      found.length === 0 ? true : found
    );
  };
  const issues = judge();
  if (issues.length === 0) return composed();
  // A contentOnly slot may keep what the document's stored version already
  // holds, so a part a block's changed defaults left behind is not refused
  // with nobody having changed it; and a placement break the stored page
  // already held is kept with a warning rather than refused. Read only once
  // such a break is found.
  if (
    !issues.some(
      issue =>
        issue.code === CONTENT_ONLY_BREAK || STORED_MAY_HOLD.has(issue.code)
    )
  ) {
    return issues;
  }
  // The forms the write changes, read once for the whole judgement.
  return changedFormsBaseline(args)().then(async stored => {
    const again = await judgedAgainstStored(
      judge,
      issues,
      stored.forms,
      args.write,
      args.path,
      composition?.()?.openBreakpointRemoval
    );
    // A stored value this cannot read may already hold every placement
    // break or name clash found, so none is refused; the server log says what
    // was kept until the page can be judged against it.
    const kept = stored.readable
      ? again
      : again.filter(issue => !STORED_MAY_HOLD.has(issue.code));
    if (kept.length < again.length) {
      composition?.()?.onPlacementUnjudged?.({
        field: args.path,
        ...documentOf(args.write),
        breaks: again.length - kept.length,
      });
    }
    return kept.length > 0 ? kept : composed();
  });
}

/**
 * The issues judged again against the stored forms, which a `contentOnly`
 * slot lets a document keep. While a breakpoint removal is open, a
 * `contentOnly` break that remains is judged once more with the stored forms
 * stripped of the removed breakpoints' values as well, so the removal's own
 * strip is kept and nothing beyond it is; while its undo is open, with what
 * the removal kept put back (`breakpoint-removal/lock-acceptance`).
 */
async function judgedAgainstStored<T extends { readonly code?: string }>(
  judge: (stored?: readonly BlockDocument[]) => T[],
  issues: T[],
  stored: readonly BlockDocument[],
  write: PluginFieldValidateArgs["write"],
  path: string,
  openRemoval: OpenRemovalReader | undefined
): Promise<T[]> {
  if (stored.length === 0) return issues;
  const again = judge(stored);
  if (!again.some(issue => issue.code === CONTENT_ONLY_BREAK)) return again;
  const work = await openRemovalFor(openRemoval, write);
  if (work === null || write === undefined) return again;
  const accepted = await acceptedForms(stored, work, lockTargetOf(write, path));
  return accepted.length === 0 ? again : judge([...stored, ...accepted]);
}

/**
 * Build the field type against the site's breakpoints.
 *
 * A factory rather than only a constant, because the breakpoint set is the
 * host's configuration: the plugin factory knows it, and the validator has no
 * other road to it — a field type's `validate` receives the value, the
 * request and the field instance, none of which carry site configuration.
 * Handing the set in here is what lets a write be judged against the same
 * breakpoints the canvas draws with.
 */
export function blocksFieldType(
  breakpoints?: BreakpointSet,
  /**
   * How the composed document is judged: where components live, the caps, and
   * how a component's hosts are found. A getter, because the plugin knows its
   * store only once it is installed; absent, only the document's own rules run.
   */
  composition?: () => CompositionSetup | undefined,
  /**
   * The site's block registry, whose nesting rules, locks and bindings a
   * document is judged by. Absent, a document's validation throws rather than
   * judging it against no blocks.
   */
  blocks?: BlockRegistryReader,
  /**
   * What a page's own code is judged with: the site code's declared policy
   * and the site's origin. Handed in when the field type is built rather
   * than read from the setup, so a dev server's config reload, which builds
   * the field type again from a definition whose `init` never runs, keeps
   * judging it. Absent, a change to page code is refused.
   */
  pageCode?: PageCodeJudgeDeps
): PluginFieldType {
  const judged = withPageCodeJudged(composition, pageCode, {
    type: BLOCKS_TYPE,
    storage: "json",
    component: BLOCKS_FIELD_COMPONENT,
    label: "Blocks",
    description: "Page built from blocks",
    category: "Structured",
    icon: "LayoutGrid",

    // An emptied field is judged too: setting it to `null` or "" drops every
    // block it holds, a locked one included, so the Layers lock is asked of
    // that write as of any other, on the data every `before*` hook has left.
    validateEmpty: true,

    /**
     * The document's own rules, run on every write.
     *
     * The engine owns every structural rule — ids, depth, node and byte caps,
     * slot legality, the kind enum — so this adapts its result rather than
     * restating any of it. Issues are addressed to the field, because the admin
     * renders a blocks field as a single control and the position inside the
     * document travels in the message.
     */
    validate: (value, args) => {
      // An empty value has no document to judge by the rules, only the locks
      // of the one it would replace.
      const emptied = value === null || value === undefined || value === "";
      const verdict = emptied
        ? true
        : judgedByRules(value, args, breakpoints, composition, blocks);
      const label =
        typeof args.field.label === "string" ? args.field.label : args.path;
      // The classes a write adds, and the breakpoints it brings styles or
      // hides under, must be ones the site defines, judged whatever the rules
      // above answered, so one round fixes both. A value judged on its own,
      // or an emptied field, references none.
      const definitions = onceAsked(composition?.()?.siteDefinitions);
      // And against one read of the page as stored, so no reference is let
      // through by a snapshot the other checks did not see.
      const storedForms = onceAsked(async () => storedFormsFor(args));
      // And the fields each collection list names, against the schema and
      // what visitors may read, on any write the server can read them for.
      const listFields = composition?.()?.listFields;
      // And what its bindings read, against each source's declared fields.
      const bindingShapes = composition?.()?.bindingShapes;
      const lists = async (): Promise<readonly PluginFieldIssue[]> => {
        if (emptied || args.write === undefined) return [];
        const maxNodes = composition?.()?.limits.maxNodes;
        const namedQueries = composition?.()?.namedQueries;
        // Where templates are stored, so a template's lists and bindings are
        // judged against the collection it draws.
        const templates = composition?.()?.templates;
        const bound =
          bindingShapes === undefined
            ? []
            : await newBindingIssues(value, args, label, {
                shapesOf: bindingShapes,
                storedForms,
                blocks: siteBlocksOf(blocks),
                ...(templates === undefined ? {} : { templates }),
                ...(maxNodes === undefined ? {} : { maxNodes }),
                // A list's item bindings, against its query's rows.
                ...(namedQueries === undefined ? {} : { namedQueries }),
                onUnjudged: bindings =>
                  composition?.()?.onBindingsUnjudged?.({
                    field: args.path,
                    ...documentOf(args.write),
                    bindings,
                  }),
              });
        if (listFields === undefined) return bound;
        const site = {
          fieldsOf: listFields,
          storedForms,
          maxNodes,
          ...(namedQueries === undefined ? {} : { namedQueries }),
          ...(templates === undefined ? {} : { templates }),
        };
        // And the fields its blocks' visibility conditions check, judged the
        // same way, since a condition the page could not check hides its block.
        const entryBlocksFields = composition?.()?.entryBlocksFields;
        return [
          ...(await newListQueryIssues(value, args, label, site)),
          ...(await newConditionIssues(value, args, label, site)),
          ...bound,
          // And the field a template's Entry content block draws, against
          // the collection the template draws, and where the document is
          // stored, since only a template may hold one.
          ...(await newEntryContentIssues(value, args, label, {
            storedForms,
            ...(templates === undefined ? {} : { templates }),
            ...(entryBlocksFields === undefined
              ? {}
              : { blocksFieldsOf: entryBlocksFields }),
            ...(site.maxNodes === undefined ? {} : { maxNodes: site.maxNodes }),
          })),
        ];
      };
      const classes = async (): Promise<readonly PluginFieldIssue[]> => {
        const listed = await lists();
        if (emptied || definitions === undefined) return listed;
        const limits = composition?.()?.limits;
        return [
          ...listed,
          ...(await newClassReferenceIssues(value, args, label, {
            classIds: async () => (await definitions()).classIds,
            limits,
            storedForms,
          })),
          ...(await newBreakpointIssues(value, args, label, {
            breakpointIds: async () => (await definitions()).breakpointIds,
            limits,
            storedForms,
          })),
          // And the variables it adds, which fences a variable's removal.
          ...(await newTokenReferenceIssues(value, args, label, {
            tokenIds: async () => (await definitions()).tokenIds,
            limits,
            storedForms,
          })),
        ];
      };
      // A value judged on its own, or a create, has no stored document to
      // hold a lock, and keeps the answer it always got, synchronously where
      // the rules gave one and nothing else is asked.
      if (!judgesLayersLocks(args)) {
        if (
          args.write === undefined ||
          emptied ||
          (definitions === undefined &&
            listFields === undefined &&
            bindingShapes === undefined)
        ) {
          return verdict;
        }
        return Promise.resolve(verdict).then(answered =>
          classes().then(found => withLockIssues(answered, found, args.path))
        );
      }
      // And the Layers locks, judged against the stored document on every
      // update, whatever the rules above answered: a write that breaks a lock
      // and also breaks a rule is told about both, so one round fixes both.
      return Promise.resolve(verdict).then(answered =>
        layersLockIssues(
          emptied ? null : value,
          args,
          label,
          composition?.()?.onLayersLockUnjudged,
          composition?.()?.openBreakpointRemoval,
          // The site's blocks, so a block stored at an older version is
          // judged upgraded, as the editor saves it.
          blocks?.migrationSource()
        ).then(locks =>
          classes().then(found =>
            withLockIssues(
              withLockIssues(answered, locks, args.path),
              found,
              args.path
            )
          )
        )
      );
    },

    /**
     * The declaration's own rules, run when a schema is registered.
     *
     * A policy that is the wrong shape, or one whose settings contradict each
     * other, is a defect in the schema rather than in any value: reporting it
     * per write would tell the writer, who cannot fix it, and would fail every
     * write until whoever declared the field noticed.
     */
    validateOptions: field => {
      const declared = (field as { blocks?: unknown }).blocks;
      if (declared === undefined) return true;

      if (
        typeof declared !== "object" ||
        declared === null ||
        Array.isArray(declared)
      ) {
        return "blocks must be an object declaring allow and/or kinds.";
      }

      const { allow, kinds } = declared as { allow?: unknown; kinds?: unknown };

      if (allow !== undefined) {
        if (!Array.isArray(allow) || allow.some(e => typeof e !== "string")) {
          return [
            {
              path: "blocks.allow",
              message: "blocks.allow must be an array of block name strings.",
            },
          ];
        }
      }

      if (kinds !== undefined) {
        if (!Array.isArray(kinds)) {
          return [
            {
              path: "blocks.kinds",
              message: "blocks.kinds must be an array of document kinds.",
            },
          ];
        }
        // An empty list accepts no document at all, so nothing could ever be
        // stored — including the empty document a required field is seeded with.
        // The contradiction is in the declaration, not in any value.
        if (kinds.length === 0) {
          return [
            {
              path: "blocks.kinds",
              message:
                "blocks.kinds cannot be empty: the field would accept no document at all. Omit it to accept a page.",
            },
          ];
        }

        // The kind set is closed. A declaration is the only place an unknown one
        // can be refused outright: the engine validates documents in forgiving
        // mode, where an unrecognised kind is a warning, and the policy check
        // then compares against the same bad value — so the field would accept
        // documents nothing else in the system understands, and seed and generate
        // for them too.
        const unknown = kinds.filter(
          kind => !(DOCUMENT_KINDS as readonly unknown[]).includes(kind)
        );
        if (unknown.length > 0) {
          return [
            {
              path: "blocks.kinds",
              message: `blocks.kinds contains unknown document kinds: ${unknown
                .map(String)
                .join(", ")}. Accepted: ${DOCUMENT_KINDS.join(", ")}.`,
            },
          ];
        }
      }

      return true;
    },

    /**
     * What the field holds before anything is written to it.
     *
     * The kind is read from the field's own policy: seeding a page into a field
     * that only accepts templates would store a value the same field rejects.
     */
    emptyValue: field => emptyBlockDocument(policyOf(field).kinds),

    codegen: {
      // Imported from this package rather than the engine directly: an app
      // depends on the plugin, and the engine is only a transitive dependency it
      // has no guarantee of being able to resolve by name.
      tsImports: [
        { names: ["BlockDocument"], from: "@nextlyhq/plugin-page-builder" },
      ],
      tsType: () => "BlockDocument",

      /**
       * The envelope, pinned to the format version the engine supports and to
       * the kinds this field accepts, so a value the generated schema admits is
       * one the server admits too. Accepting any numeric version would let an app
       * validate a document the write path then rejects. The node tree is checked
       * in depth by the engine on write rather than restated here.
       */
      zodSchema: field => {
        const kinds = policyOf(field).kinds;
        // The default from its one statement, which the validator reads too.
        const accepted = kinds ?? DEFAULT_ACCEPTED_KINDS;
        const kindSchema = `z.enum([${accepted
          .map(kind => `"${String(kind).replace(/["\\]/g, "\\$&")}"`)
          .join(", ")}])`;
        return `z.object({ formatVersion: z.literal(${DOCUMENT_FORMAT_VERSION}), kind: ${kindSchema}, nodes: z.array(z.unknown()) }).passthrough()`;
      },
    },
  });
  // And the caller's Page Builder switches, on top of every other rule.
  return withStoredLook(withRoleRightsJudged(composition, blocks, judged));
}

/**
 * The field type, which judges nothing where the check it is asked in is a look at the stored value
 * alone (`stored-look`). Only a change of an entry can be one, and is judged by a promise anyway.
 */
function withStoredLook(type: PluginFieldType): PluginFieldType {
  const judged = type.validate;
  if (judged === undefined) return type;
  return {
    ...type,
    validate: (value, args) =>
      judgesLayersLocks(args)
        ? import("./stored-look").then(async ({ isLookedAt }) =>
            (await isLookedAt(args)) ? true : judged(value, args)
          )
        : judged(value, args),
  };
}

/**
 * The field type with the caller's Page Builder switches judged too, on any
 * write of a value, whatever the other rules answered, so one round names
 * every problem (`role-rights-judgement`). A field built with no block
 * registry judges against none, so every prop change asks every switch: the
 * other rules refuse to judge such a document anyway.
 */
function withRoleRightsJudged(
  composition: (() => CompositionSetup | undefined) | undefined,
  blocks: BlockRegistryReader | undefined,
  type: PluginFieldType
): PluginFieldType {
  return judgedOnTop(
    type,
    // Core says no entry write is behind the value: no page is changed,
    // nothing to ask. A value with no write and no such word is judged, and
    // refused.
    (_value, args) => args.write === undefined && args.notAnEntryWrite === true,
    (value, args, label, stored) => {
      const setup = composition?.();
      return roleRightIssues(value, args, label, stored, {
        definitions: blocks ?? NO_BLOCKS,
        ...(blocks === undefined
          ? {}
          : {
              migration: blocks.migrationSource(),
              detach: {
                nesting: blocks.nestingSource(),
                blocks: blocks.blockSource(),
              },
            }),
        library: { patterns: setup?.patterns, components: setup?.store },
      });
    }
  );
}

/**
 * A field type with more issues judged on top of its own rules, whatever
 * they answered, so one round names every problem, from one read of the
 * stored forms the write changes. `skips` answers the type's own verdict
 * alone, for a value there is nothing more to judge in.
 */
function judgedOnTop(
  type: PluginFieldType,
  skips: (value: unknown, args: PluginFieldValidateArgs) => boolean,
  judge: (
    value: unknown,
    args: PluginFieldValidateArgs,
    label: string,
    stored: () => Promise<StoredForms>
  ) => Promise<readonly PluginFieldIssue[]>
): PluginFieldType {
  const judged = type.validate;
  if (judged === undefined) return type;
  return {
    ...type,
    validate: (value, args) => {
      const answered = judged(value, args);
      if (skips(value, args)) return answered;
      const label =
        typeof args.field.label === "string" ? args.field.label : args.path;
      const stored = onceAsked(changedFormsBaseline(args));
      return Promise.resolve(answered).then(async verdict =>
        withLockIssues(
          verdict,
          await judge(value, args, label, stored),
          args.path
        )
      );
    },
  };
}

/** No blocks: every prop is one no block declares, so every change asks every switch. */
const NO_BLOCKS: PageEditDefinitions = { get: () => undefined };

/**
 * The field type with no site breakpoints attached.
 *
 * Kept as a constant because it is public API and because a registry needs a
 * stable identity to compare against; the plugin factory registers the
 * breakpoint-aware instance instead.
 */
export const BLOCKS_FIELD_TYPE: PluginFieldType = blocksFieldType();

/**
 * Whether a blocks value holds custom CSS, its own or any block's, read
 * within the site's node cap where the site is set up.
 */
function holdsCustomCss(
  value: unknown,
  limits: CompositionSetup["limits"] | undefined
): boolean {
  const held = customCssHeldBy(value, limits);
  return held.document !== null || held.blocks.length > 0;
}

/**
 * The field type with a page's own code and the value's custom CSS judged
 * too, on any write that changes either, whatever the document's own rules
 * answered, so one round fixes all: who may change them, what can't be
 * stored, and what the site's declared policy would block unacknowledged
 * (`page-code-judgement`, `custom-css-judgement`).
 */
function withPageCodeJudged(
  composition: (() => CompositionSetup | undefined) | undefined,
  pageCode: PageCodeJudgeDeps | undefined,
  type: PluginFieldType
): PluginFieldType {
  // The caps the site's pages are drawn under, so the CSS of every block a
  // page draws is read; the engine's defaults where it is not set up.
  const limitsNow = () => composition?.()?.limits;
  return judgedOnTop(
    type,
    // Run on every write, whatever else is set up: with no write behind the
    // value, code and CSS are refused as from nobody. No write, and neither
    // code nor CSS: nothing of either to judge.
    (value, args) =>
      args.write === undefined &&
      pageCodeOf(value) === null &&
      !holdsCustomCss(value, limitsNow()),
    async (value, args, label, stored) => [
      ...(await pageCodeIssues(value, args, label, pageCode, stored)),
      ...(await customCssIssues(
        value,
        args,
        label,
        stored,
        // Where saved sections and components are kept, once the setup is
        // installed.
        {
          patterns: composition?.()?.patterns,
          components: composition?.()?.store,
        },
        limitsNow()
      )),
    ]
  );
}
