/**
 * A role's Page Builder switches, judged on the server on every write of a
 * blocks value, whatever the editor hid or offered first.
 *
 * The write is compared with the stored forms it changes
 * (`changedFormsBaseline`), and each kind of change it makes
 * (`pageEditKinds`: words, structure, layout, custom values, code) asks the
 * switch that covers it (`role-rights`). A caller without one is refused,
 * naming every switch the change needs, and nothing is stored. A write that
 * changes nothing a switch covers (a publish of the stored draft, a save of
 * other fields) asks none.
 *
 * Who is asked: a person or an API key, on their own permissions. Trusted
 * server code (`system`) passes. A write that names no caller is refused a
 * change a permission covers, since nothing tells it apart from a person's:
 * core names the caller on every write it judges.
 *
 * A block the write adds may copy one it did not author: a duplicate of a
 * block the page holds, the entry a create copies, a section placed from the
 * site's library, or a component a stored form placed and the write detached.
 * Those bring their design whole and ask only to be placed, so the library is
 * read, within the same bound as the custom CSS check, only where a placed
 * block would otherwise count as more.
 *
 * @module fields/role-rights-judgement
 */
import {
  COMPONENT_INSTANCE_TYPE,
  isPlainRecord,
  pageEditKindsPerForm,
  walkNodes,
  type BlockDocument,
  type BlockNode,
  type MigrationSource,
  type PageEditDefinitions,
  type PageEditKind,
} from "@nextlyhq/blocks-engine";
import type {
  PluginFieldIssue,
  PluginFieldValidateArgs,
  PluginFieldWrite,
} from "@nextlyhq/plugin-sdk";

import { asDocument } from "../component-store-source";

import type { JudgedField, StoredForms } from "./added-undefined-ids";
import { copiedSourceValues } from "./copied-source";
import type { CssLibrary, StoreAddress } from "./custom-css-judgement";
import { detachedCopies, type DetachSource } from "./detached-copies";
import { upgradedBy } from "./layers-lock-judgement";
import {
  RIGHT_FOR_KIND,
  ROLE_RIGHT_REFUSED,
  ROLE_RIGHTS,
  roleRightRefusal,
  type RoleRightName,
} from "./role-rights";
import { rowStoredForms } from "./row-stored-forms";

/** The field judged, with the write's top-level payload (a row's id among it). */
type JudgedWrite = JudgedField & {
  readonly data?: Record<string, unknown>;
  /** Core's word that the write drops the field with its row or group. */
  readonly dropped?: PluginFieldValidateArgs["dropped"];
  /** Core's word that no entry write is behind the value. */
  readonly notAnEntryWrite?: true;
};

/** The most library documents one write reads to vouch for its new blocks. */
const MAX_LIBRARY_READ = 20;

/** What judging the switches needs beyond the write. */
export interface RoleRightsJudgeDeps {
  /**
   * The site's blocks: which tab each prop is on, and what a block starts as
   * when it is placed.
   */
  readonly definitions: PageEditDefinitions;
  /** Upgrades stored blocks to their current version before comparing. */
  readonly migration?: MigrationSource;
  /** Where saved sections and components are kept. */
  readonly library?: CssLibrary;
  /** How a placed component is detached, so the blocks it leaves are recognised. */
  readonly detach?: DetachSource;
}

/** The saved sections new blocks were placed from, and the components the stored forms placed. */
function libraryIds(
  written: BlockDocument | null,
  stored: readonly BlockDocument[]
): { sections: string[]; components: string[] } {
  const sections = new Set<string>();
  const components = new Set<string>();
  walkNodes(written?.nodes ?? [], (node: BlockNode) => {
    const origin = (node as { origin?: unknown }).origin;
    if (
      isPlainRecord(origin) &&
      origin.from === "pattern" &&
      typeof origin.id === "string"
    ) {
      sections.add(origin.id);
    }
  });
  for (const form of stored) {
    walkNodes(form.nodes ?? [], (node: BlockNode) => {
      const props = (node as { props?: unknown }).props;
      if (
        node.type === COMPONENT_INSTANCE_TYPE &&
        isPlainRecord(props) &&
        typeof props.componentId === "string"
      ) {
        components.add(props.componentId);
      }
    });
  }
  return { sections: [...sections], components: [...components] };
}

/** One stored library document, by id, in one form. */
type LibraryForm = ReadonlyMap<string, BlockDocument>;

/** The stored documents of a library, by form; one that can't be read vouches for nothing. */
async function libraryDocuments(
  write: PluginFieldWrite,
  store: StoreAddress | undefined,
  ids: readonly string[]
): Promise<LibraryForm[]> {
  if (store === undefined || ids.length === 0) return [];
  const read = ids.slice(0, MAX_LIBRARY_READ);
  const documents: LibraryForm[] = [];
  // Both forms, deliberately: the editor draws a placed component with its
  // working draft overlaid (`library-route`), so a component detached there
  // leaves what the draft drew; and a section's either form is the library's
  // own content, as the custom CSS check reads it.
  for (const form of ["published", "draft"] as const) {
    try {
      const found = await write.readStoredOf({
        collection: store.collection,
        ids: read,
        field: store.field,
        form,
      });
      const byId = new Map<string, BlockDocument>();
      for (const [id, stored] of found) {
        if (stored.kind !== "value") continue;
        const document = asDocument(stored.value);
        if (document !== null) byId.set(id, document);
      }
      documents.push(byId);
    } catch {
      continue;
    }
  }
  return documents;
}

/**
 * What a dropped field held, as the stored forms it is judged against: one
 * that can't be read, or isn't a document, is unreadable, so the drop is
 * judged a removal of whatever it held.
 */
function droppedForms(
  dropped: NonNullable<PluginFieldValidateArgs["dropped"]>
): StoredForms {
  const held = dropped.readable ? asDocument(dropped.stored) : null;
  return held === null
    ? { readable: false, forms: [] }
    : { readable: true, forms: [held] };
}

/** The switches a set of kinds of change asks for, in the table's order. */
function rightsFor(kinds: ReadonlySet<PageEditKind>): RoleRightName[] {
  const wanted = new Set([...kinds].map(kind => RIGHT_FOR_KIND[kind]));
  return (Object.keys(ROLE_RIGHTS) as RoleRightName[]).filter(right =>
    wanted.has(right)
  );
}

/**
 * The kinds of change a write makes to each stored form it changes (a draft
 * save changes the draft; a publish, either), read against those forms, the
 * entry a create copies, and, where blocks it placed would otherwise count as
 * more than placing, the library they came from.
 */
async function kindsOfChange(
  value: unknown,
  args: JudgedWrite,
  stored: () => Promise<StoredForms>,
  deps: RoleRightsJudgeDeps
): Promise<Set<PageEditKind>[]> {
  const emptied = value === null || value === undefined || value === "";
  const upgrade = upgradedBy(deps.migration);
  // Both sides upgraded to the blocks' current versions, so a block stored,
  // or sent, at an older version is compared as the editor saves it.
  const sent = emptied ? null : asDocument(value);
  const written = sent === null ? null : upgrade(sent);
  // A field in a repeater's row has no stored form core's read can name; it
  // is read from the entry instead, so an unchanged row asks nothing.
  // A field dropped with its row or group is judged against what core read
  // it held; any other field in a row, against its row read from the entry.
  const asked =
    args.dropped === undefined ? await stored() : droppedForms(args.dropped);
  const forms =
    asked.readable || args.dropped !== undefined
      ? asked
      : await rowStoredForms(args);
  const baselines = forms.readable ? forms.forms.map(upgrade) : [];
  // Emptying a page that can't be read is a removal of whatever it held.
  if (written === null && !forms.readable) return [new Set(["structure"])];
  const copied = (await copiedSourceValues(args))
    .map(asDocument)
    .filter((doc): doc is BlockDocument => doc !== null)
    .map(upgrade);
  const read = (vouched: readonly BlockDocument[]) =>
    pageEditKindsPerForm(written, baselines, {
      definitions: deps.definitions,
      vouched,
    });
  const perForm = read(copied);
  // The library only vouches for blocks the write adds, which a write with no
  // structure change has none of; and a write that only places asks nothing
  // the library could take away.
  const vouchable = perForm.some(
    kinds =>
      kinds.has("structure") && [...kinds].some(kind => kind !== "structure")
  );
  if (!vouchable || args.write === undefined) return perForm;
  const ids = libraryIds(written, baselines);
  const upgradeEach = (form: LibraryForm): LibraryForm =>
    new Map([...form].map(([id, document]) => [id, upgrade(document)]));
  const sections = (
    await libraryDocuments(args.write, deps.library?.patterns, ids.sections)
  ).map(upgradeEach);
  const components = (
    await libraryDocuments(args.write, deps.library?.components, ids.components)
  ).map(upgradeEach);
  // A component detached leaves what its stored instance drew, its own
  // overrides among it, not the definition alone.
  const detached = components.flatMap(form =>
    detachedCopies(baselines, form, deps.detach)
  );
  const library = [...sections, ...components].flatMap(form => [
    ...form.values(),
  ]);
  return library.length === 0 && detached.length === 0
    ? perForm
    : read([...copied, ...library, ...detached]);
}

/**
 * The issues a write raises for switches its caller lacks: none where it
 * changes nothing a switch covers, or the caller holds every one it needs.
 */
export async function roleRightIssues(
  value: unknown,
  args: JudgedWrite,
  label: string,
  stored: () => Promise<StoredForms>,
  deps: RoleRightsJudgeDeps
): Promise<PluginFieldIssue[]> {
  // A value core says no entry write is behind (a default fill, a stored
  // value judged again) changes no page. One with neither is a write core
  // did not name, refused below as one naming no caller is.
  if (args.write === undefined && args.notAnEntryWrite === true) return [];
  const caller = args.write?.caller;
  // Trusted server code passes, as the write's own access lets it: core
  // names it `system` wherever the write is made with `overrideAccess`.
  if (caller?.kind === "system") return [];
  const perForm = (await kindsOfChange(value, args, stored, deps)).map(
    rightsFor
  );
  // Nothing a switch covers, against some form the write changes.
  if (perForm.some(needed => needed.length === 0)) return [];
  // A write that names no caller cannot be told apart from a person's, so a
  // change a permission covers is refused rather than let through.
  if (caller === undefined) {
    return [
      {
        path: args.path,
        code: ROLE_RIGHT_REFUSED,
        message: `${label}: this page can't be changed here: the write doesn't say who is making it.`,
      },
    ];
  }
  const missing = await fewestMissing(caller, perForm);
  return missing.length === 0
    ? []
    : [
        {
          path: args.path,
          code: ROLE_RIGHT_REFUSED,
          message: roleRightRefusal(label, missing),
        },
      ];
}

/**
 * The switches the caller lacks for the change to the form it is allowed
 * most of: none where it holds every switch the change to some form needs,
 * as it may publish over either. Each switch is asked once.
 */
async function fewestMissing(
  caller: { can(action: string, resource: string): Promise<boolean> },
  perForm: readonly (readonly RoleRightName[])[]
): Promise<RoleRightName[]> {
  const held = new Map<RoleRightName, boolean>();
  const holds = async (right: RoleRightName) => {
    const known = held.get(right);
    if (known !== undefined) return known;
    const { action, resource } = ROLE_RIGHTS[right];
    const answer = await caller.can(action, resource);
    held.set(right, answer);
    return answer;
  };
  let missing: RoleRightName[] | undefined;
  for (const needed of perForm) {
    const lacking: RoleRightName[] = [];
    for (const right of needed) if (!(await holds(right))) lacking.push(right);
    if (lacking.length === 0) return [];
    if (missing === undefined || lacking.length < missing.length) {
      missing = lacking;
    }
  }
  return missing ?? [];
}
