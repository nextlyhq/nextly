/**
 * The block definition API. `defineBlock` describes one block type: its schema
 * version and upgrade steps, the props it accepts, the slots it nests children
 * in, the style capabilities it opts into, how it renders, and the metadata an
 * editor needs.
 *
 * Framework-agnostic by construction. The engine stores definitions (including
 * their `render` function) but never calls a UI library itself, so `render`'s
 * return type is opaque here and narrowed by the React binding package. That is
 * what keeps this package dependency-free and usable from any runtime.
 */
import type { ContentModel } from "./content-model";
import type { BlockNode, BlockPart, NodeStyles, TokenRef } from "./document";
import type {
  MigrationDrops,
  MigrationMap,
  MigrationRenames,
} from "./migration";
import type { BoundValue } from "./resolve-bindings";

/** Why a block needs JavaScript in the browser. */
export interface BlockIsland {
  /**
   * What the block does that markup and CSS cannot.
   *
   * Required, and the requirement is the point: a block becomes heavier for
   * every visitor the moment it declares this, and the author is the only one
   * who knows whether that trade was worth it. A reviewer reading `island: {}`
   * learns that somebody opted in; reading a sentence, they can disagree.
   */
  reason: string;
}

/**
 * How deep a list's `item` schemas nest before the editor stops drawing them:
 * a list of records holding lists, and so on, this many levels down. Any
 * reader that walks item schemas the editor draws (which relation targets a
 * search may read, for one) walks exactly this far, so what is drawn and what
 * is allowed cannot disagree.
 *
 * @experimental
 */
export const ITEM_SCHEMA_MAX_DEPTH = 4;

/**
 * A prop's schema entry. Structural on purpose: the engine only needs each
 * prop's declared `type` (for the generated manifest and for deriving editor
 * controls); the full field-configuration vocabulary lives in the field system
 * that produces these objects.
 *
 * @experimental Re-exported to plugin authors as `@nextlyhq/plugin-sdk/blocks`.
 *   Settles at the end of the engine phase.
 */
export interface PropSchema {
  type: string;
  /**
   * Whether an editor may let an author type this value directly on the canvas.
   *
   * Opt-in per prop, and it is a claim about the PROP rather than about the
   * block: a quote's quoted text is edited in place, while the URL it cites is
   * not, and no block-level flag can say that. Named after the same opt-in in
   * Puck, whose `contentEditable` is likewise declared per field.
   *
   * Declaring it is half of the contract. The other half is the block marking
   * WHICH element carries the value, through `markProp` in
   * {@link BlockRenderArgs} — a prop declared inline whose element is never
   * marked simply is not editable in place, which is the safe direction: the
   * inspector still edits it.
   */
  inline?: boolean;
  /**
   * What the prop is to an author. `"content"` marks what the block SAYS: its
   * text, its media, its links. Inside a slot locked `"contentOnly"` these are
   * the only props that can change; every other prop, and the block's styles,
   * classes, visibility and custom CSS, stay as the block started.
   *
   * WordPress's spelling, from its block attributes' `role: "content"`, so a
   * block author who knows one knows the other. Left out, the prop is design or
   * configuration. Registration refuses any other value, naming the prop.
   */
  role?: "content";
  /**
   * What an author calls the prop, in plain words: "Image", "Alt text",
   * "Open in a new tab". The editor's controls are labelled with it, and fall
   * back to the prop's name, spaced and capitalised, when it is left out.
   *
   * For an on/off prop, say what "on" does ("Open by default"), since the
   * control is a switch and its label is the whole of what it explains.
   */
  label?: string;
  /**
   * For a prop holding words, what an editor shows, grayed, while it is empty
   * ("Type text…"), so a new block is visible without holding words its
   * author never wrote. Never stored and never drawn on a published page.
   *
   * Naming one also means the block is ADDED without the example's value for
   * this prop: it starts empty and shows these words instead, while every
   * other example value is still placed and the example stays whole for
   * previews. For a list of words (an `array` of `text`), a new block starts
   * with one empty item, and each empty item shows the words.
   *
   * @experimental
   */
  placeholder?: string;
  /**
   * What an author calls each of a select's `options`, keyed by the stored
   * value: `{ lazy: "Load when near the screen" }`. An option left out is
   * shown as its value. The stored value never changes with its name.
   */
  optionLabels?: Readonly<Record<string, string>>;
  /**
   * For a `media` prop, the kinds of file the picker offers, as an `accept`
   * list (`image/*`), so an image is never given a PDF to draw.
   */
  accept?: string;
  /**
   * For a `media` or `upload` prop: the block's `url` prop that holds an image
   * by its address rather than its library id, as core/image's `mediaId` and
   * `src` are. Declared, never guessed from the props beside it: unbinding an
   * image a visitor saw by its address keeps that address here, since the
   * media prop can hold only a library id. Registration refuses one that
   * names no `url` prop of the block.
   */
  addressProp?: string;
  /**
   * Which tab of the block's settings the prop is edited in: `"content"`
   * (what the block says, shows or links to), `"style"` (how it looks) or
   * `"advanced"`. Left out, the prop is in Content, so a block that declares
   * none keeps every prop where it always was.
   *
   * Registration refuses a prop that is what the block says
   * (`role: "content"`) anywhere but Content, any other tab name, and, in
   * Style, a prop holding text, media, an address, a relation or a list.
   *
   * @experimental
   */
  group?: PropGroup;
  /**
   * The section inside the tab the prop is drawn in, in plain words: "Link",
   * "Behaviour". Left out, a Content prop is in a section named after the
   * block and an Advanced prop in "HTML". A Style prop names one of the Style
   * tab's sections ({@link STYLE_SECTION_KEYS}), and must.
   *
   * @experimental
   */
  section?: string;
  /**
   * What the prop writes to the page, for an author who reads HTML or CSS:
   * one string for the prop, or one per option value of a select
   * (`{ section: "section" }`), shown beside the plain words.
   *
   * @experimental
   */
  code?: string | Readonly<Record<string, string>>;
  /**
   * For a `text` or `textarea` prop, or a list of texts (an `array` of
   * `text`, where it holds for each item), the most characters the text
   * may hold, counted as people see them (`countCharacters`): an emoji, or
   * an Urdu letter with its marks, is one.
   *
   * Declared once, here, and read everywhere a text arrives: the editor's
   * field counts down from 80% of it and says when the text is over, and a
   * page's save refuses a text over it, naming the block and the field,
   * however the page was written (the editor, the API, an import or a
   * duplicate). A text is never cut to fit: what is typed past the limit
   * stays for its author to shorten. A text a page already stored over it
   * is kept until that text is changed.
   *
   * @experimental
   */
  maxLength?: number;
  /**
   * For a `text` prop, that the text is the words of a button or another
   * action, drawn on one line: the editor advises a shorter one, without
   * refusing it, once it would wrap on the narrowest screen.
   *
   * @experimental
   */
  actionLabel?: boolean;
  [option: string]: unknown;
}

/**
 * The tabs a block's setting can be edited in. A prop names one as its
 * `group`; Content is the default.
 *
 * @experimental
 */
export const PROP_GROUPS = ["content", "style", "advanced"] as const;

/** One of {@link PROP_GROUPS}. @experimental */
export type PropGroup = (typeof PROP_GROUPS)[number];

/**
 * The Style tab's sections, by key: what a `"style"` prop's `section` names.
 * The editor draws its Style sections under the same keys.
 *
 * @experimental
 */
export const STYLE_SECTION_KEYS = [
  "icon",
  "layout",
  "spacing",
  "size",
  "position",
  "typography",
  "background",
  "border",
  "effects",
] as const;

/** One of {@link STYLE_SECTION_KEYS}. @experimental */
export type StyleSectionKey = (typeof STYLE_SECTION_KEYS)[number];

/**
 * The prop types that hold what a block says (text, media, an address, a
 * relation, a list of items), which are never how it looks, so never Style.
 */
const SAID_TYPES: ReadonlySet<string> = new Set([
  "text",
  "textarea",
  "richText",
  "media",
  "upload",
  "url",
  "relation",
  "entryField",
  "array",
]);

/** Where a prop is edited: its tab, and the section inside it. */
export interface PropPlace {
  readonly tab: PropGroup;
  /**
   * The section's name: the prop's own, the block's label on Content, "HTML"
   * on Advanced, or a Style section's key.
   */
  readonly section: string;
}

/** Whether a value names one of the tabs a prop can be edited in. */
function isPropGroup(value: unknown): value is PropGroup {
  return PROP_GROUPS.some(group => group === value);
}

/**
 * Where a prop is edited, with its defaults applied: Content and a section
 * named `blockLabel` where it declares neither. Read from a schema a
 * registered block was accepted with, so the tab is one of the three.
 *
 * @experimental
 */
export function propPlace(schema: PropSchema, blockLabel: string): PropPlace {
  const tab = isPropGroup(schema.group) ? schema.group : "content";
  const own =
    typeof schema.section === "string" && schema.section.trim() !== ""
      ? schema.section
      : undefined;
  if (own !== undefined) return { tab, section: own };
  return { tab, section: tab === "advanced" ? "HTML" : blockLabel };
}

/**
 * Why a prop cannot be placed where it says, in plain words naming the block
 * and the prop, or `undefined` where it can. What registration refuses.
 *
 * @experimental
 */
export function propPlacementRefusal(
  blockName: string,
  propName: string,
  schema: Readonly<Record<string, unknown>>
): string | undefined {
  const where = `block "${blockName}" setting "${propName}"`;
  const { group, section, role, type } = schema;
  if (group !== undefined && !isPropGroup(group)) {
    return `${where} names the tab ${JSON.stringify(group)}, which is not one of content, style or advanced.`;
  }
  if (section !== undefined && typeof section !== "string") {
    return `${where} names its section with something other than words.`;
  }
  if (group === undefined || group === "content") return undefined;
  if (role === "content") {
    return `${where} is what the block says (role "content"), so it belongs in the content tab, not ${group}.`;
  }
  if (group !== "style") return undefined;
  if (typeof type === "string" && SAID_TYPES.has(type)) {
    return `${where} holds ${type} content, which belongs in the content tab, not style.`;
  }
  if (!STYLE_SECTION_KEYS.some(key => key === section)) {
    return `${where} is in the style tab, so its section must be one of ${STYLE_SECTION_KEYS.join(", ")}.`;
  }
  return undefined;
}

/**
 * The prop that holds an image by its address for the media prop `prop`, as
 * the block's definition declares it ({@link PropSchema.addressProp}), or
 * `undefined` when it declares none.
 *
 * @experimental Settles with the editor's binding controls.
 */
export function addressPropOf(
  props: Readonly<Partial<Record<string, PropSchema>>> | undefined,
  prop: string
): string | undefined {
  const schema = props?.[prop];
  // Read on a media prop alone, as registration judges it: elsewhere the key
  // is a block's own extension option.
  if (schema?.type !== "media" && schema?.type !== "upload") return undefined;
  const declared = schema.addressProp;
  return typeof declared === "string" && declared !== "" ? declared : undefined;
}

/**
 * How firmly a slot's children are fixed.
 *
 * The values are WordPress's `templateLock` names. `false` is a slot declaring
 * itself unlocked, which is not the same as declaring nothing: see
 * {@link SlotSpec.lock}.
 */
export type SlotLock = "all" | "insert" | "contentOnly" | false;

/** One named child region a container block exposes. */
export interface SlotSpec {
  /**
   * Block names allowed in this slot; a trailing `*` matches a namespace
   * (`"core/*"`). Omitted means any block is allowed.
   */
  allow?: string[];
  /**
   * What this slot starts with when its block is first placed.
   *
   * Each entry declares one starting child by TYPE, and a type cannot carry an
   * id. That is the whole point: an expander mints a fresh id per entry per
   * instance, so two parents built from one declaration cannot collide on
   * `duplicate-node-id`. A stored list of NODES has the opposite property —
   * its ids are literal, so the second expansion repeats the first's — which is
   * why this names types rather than holding nodes.
   *
   * A LIST of per-item declarations rather than a type and a count, because the
   * entries must be allowed to differ: an unequal split declares a different
   * width per column, and one shared `props` cannot express that. The uniform
   * case repeats an entry, which costs a few characters and keeps one shape.
   *
   * Order is the order the children are created in. An entry naming a type the
   * expander cannot resolve contributes no child, so an unknown type yields a
   * shorter slot rather than a node the renderer would replace with a
   * placeholder.
   */
  defaultBlock?: readonly { type: string; props?: Record<string, unknown> }[];
  /**
   * Whether this slot's children are fixed to the ones it starts with, as
   * WordPress's `templateLock` means it.
   *
   * A locked slot holds exactly the children {@link defaultBlock} gives it when
   * the block is inserted, and a locked slot declaring no starting children
   * holds none.
   *
   * - `"insert"` fixes which children it holds, and lets them be reordered.
   * - `"all"` fixes which children it holds and their order. Their content and
   *   design stay editable.
   * - `"contentOnly"` fixes which children it holds and their order, and
   *   everything about them but their content: only the props their blocks
   *   declare with `role: "content"` can change.
   * - `false` declares the slot unlocked.
   *
   * Checked when a document is validated with a definitions source, which is
   * how a save is judged, so a stored document cannot hold a locked slot in any
   * other arrangement whoever wrote it. Changing what a locked slot starts with
   * therefore changes the block's stored shape: bump `version` and migrate the
   * nodes already stored.
   *
   * Inherited: a slot that declares no lock takes the lock of the slot its
   * block sits in. `false` stops that, except beneath `"contentOnly"`, which a
   * slot inside it cannot loosen.
   */
  lock?: SlotLock;
}

/**
 * What one support declaration may say: on, off, or a set of named sub-flags.
 *
 * @experimental Re-exported to plugin authors as `@nextlyhq/plugin-sdk/blocks`.
 *   Settles at the end of the engine phase.
 */
export type BlockSupportValue = boolean | Record<string, boolean>;

/**
 * Style capabilities a block opts into. Each key must be a registered support
 * (built-in or added via `registerSupport`); `true` enables the whole group and
 * an object enables individual sub-flags.
 *
 * Open at this level because the registry holds blocks from every source and
 * validates their keys against what is registered at boot. The AUTHORING type
 * is narrower and lives in `@nextlyhq/plugin-sdk/blocks`, where a plugin author
 * can reach it: an augmentation has to name a module that resolves from the
 * augmenting file, and a plugin installs the SDK rather than this package.
 *
 * @experimental Re-exported to plugin authors as `@nextlyhq/plugin-sdk/blocks`.
 *   Settles at the end of the engine phase.
 */
export type BlockSupports = Record<string, BlockSupportValue>;

/**
 * The kinds of replaced content a block type may say it renders
 * (`BlockDefinition.replacedContent`): a picture, a video, or an embedded
 * frame.
 *
 * @experimental Re-exported to plugin authors as `@nextlyhq/plugin-sdk/blocks`.
 *   Settles once a block outside the core library declares it.
 */
export type BlockReplacedContent = "picture" | "video" | "embed";

/** A path to an editor component, resolved through the admin import map. */
export type ComponentPath = string;

/**
 * The icon names an editor can draw.
 *
 * CONCEPTS, not the names of any icon library's exports. This list is part of
 * the block contract, and `lucide-react` — what the builder happens to draw
 * with today — is a PEER dependency admitting any `>=0.400.0`, so a host may
 * supply a release in which a given export was renamed or dropped. Naming its
 * exports here would let that break a stored plugin block whose author did
 * nothing wrong, and would freeze the editor's art direction into every block
 * definition ever written. A concept is stable in a way an export is not: the
 * builder can re-skin, or change libraries entirely, without a block file
 * changing.
 *
 * Deliberately small and generic rather than one entry per core block. A
 * per-block list would say nothing a block's own name does not, and would leave
 * a plugin author with nothing to choose from — the point of a vocabulary is
 * that a block nobody has written yet already has a word for what it looks
 * like.
 */
export const BLOCK_ICONS = [
  // Structure
  "section",
  "container",
  "columns",
  "column",
  "card",
  "grid",
  "accordion",
  "panel",
  "tabs",
  "divider",
  "spacer",
  // Content
  "heading",
  "text",
  "rich-text",
  "list",
  "quote",
  "code",
  "table",
  "link",
  // Media
  "image",
  "gallery",
  "video",
  "audio",
  "embed",
  "map",
  // Interactive and data
  "button",
  "form",
  "search",
  "loop",
  "chart",
  "calendar",
  "user",
  "cart",
  "star",
  // A component the site made, so the Add panel can say what it is at a glance.
  "component",
  // An entry's own content drawn inside its template.
  "entry",
] as const;

/**
 * A block's icon: one of the concepts above, or a name an editor knows of its
 * own.
 *
 * The `(string & {})` arm keeps autocomplete for the vocabulary while admitting
 * a name only a particular editor can resolve, the same bargain
 * `FieldTypeId` strikes for plugin-contributed field types. An editor that
 * meets a name it cannot draw falls back to a generic mark rather than
 * refusing the block — an unknown icon is a cosmetic gap, and a block missing
 * from the palette over one would be a functional loss out of all proportion.
 */
export type BlockIcon = (typeof BLOCK_ICONS)[number] | (string & {});

/** Editor-only metadata. Never serialized into a document. */
export interface BlockEditorMeta<P extends object = Record<string, unknown>> {
  label?: string;
  /**
   * What the palette and the layers tree draw beside this block's name.
   *
   * Absent is legitimate and stays legitimate: the editor draws its generic
   * mark, which is why no block is required to answer this.
   */
  icon?: BlockIcon;
  /** Palette grouping, e.g. "structure" | "content" | "media". */
  category?: string;
  /** Extra search terms for the block palette. */
  keywords?: string[];
  /** Named preset variations offered when inserting. */
  variations?: BlockVariation<P>[];
  /**
   * The block's own inspector, drawn in place of the controls the editor would
   * generate from its `props`. A component path (`"module#Export"`) that the
   * app's generated component map imports, given the inspector props the
   * engine also exports.
   *
   * Only the content controls are replaced: the editor still draws the
   * block's identity, its CSS id and attributes, and its Style tab, because
   * those are the same for every block and a plugin redrawing them would be a
   * second, drifting copy. A path nothing registered falls back to the
   * generated controls.
   */
  component?: ComponentPath;
}

/**
 * What a block's custom inspector ({@link BlockEditorMeta.component}) is given.
 *
 * @experimental The contract will grow with the editor's controls registry, so
 *   a plugin should expect additions.
 *
 * Inspector-only: the canvas draws the block with its `render` as it draws
 * every other block, so a custom inspector never changes what the page shows
 * except through `commit`.
 */
export interface BlockInspectorProps<
  P extends object = Record<string, unknown>,
> {
  /** The selected node, as the document holds it now. */
  readonly node: BlockNode;
  /** The node's props, as stored. Read these rather than `node.props`'s type. */
  readonly props: Readonly<Partial<P>>;
  /**
   * Set one prop. The same path the generated controls write through, so the
   * change is one step in the editor's history and is validated as theirs is.
   *
   * Refused, with nothing written, while the block is read-only, and inside
   * an area locked `"contentOnly"` for any prop not declared
   * `role: "content"`, whatever the component does: the flag below is for
   * drawing, and the refusal is the host's.
   */
  readonly commit: (name: Extract<keyof P, string>, value: unknown) => void;
  /**
   * Whether the block may not be changed at all: locked in Layers. Draw the
   * controls disabled while it is true. Inside an area locked
   * `"contentOnly"` it stays false, because the block's content props may
   * still change there; only those commits are accepted.
   */
  readonly readOnly: boolean;
}

/**
 * A named preset for inserting a block. Its props are typed against the
 * block's own props, so a preset cannot introduce a value the renderer does
 * not accept.
 */
export interface BlockVariation<P extends object = Record<string, unknown>> {
  name: string;
  label?: string;
  props?: Partial<P>;
  /**
   * A LOOK rather than an insert preset: the styles of one named variant of the block
   * (Outline, Rounded), which an author picks for a block already on the page. The site
   * receives it as a shared style bound to this block type (`blockLooks`), which it may edit;
   * a variation with styles is not offered as a separate insert entry.
   *
   * @experimental
   */
  styles?: NodeStyles;
  /**
   * Names the block's own look, its `baseStyles`, as one of its looks (a button's Primary).
   * Carries no styles of its own: wearing it is wearing no look.
   *
   * @experimental
   */
  isDefault?: true;
}

/**
 * What a block's `render` receives.
 *
 * @experimental Re-exported to plugin authors as `@nextlyhq/plugin-sdk/blocks`.
 *   Settles at the end of the engine phase.
 */
export interface BlockRenderArgs<P, C = unknown> {
  props: P;
  node: BlockNode;
  /**
   * The generated class the block MUST place on its own root element.
   *
   * Styles for the block's own element target this. A block that draws more
   * than one element marks the others with {@link partClass} instead — this
   * one names the root and only the root, so two elements never answer to one
   * node's identity.
   */
  className: string;
  /**
   * The class marking one of the elements this block declares in `parts`.
   *
   * Placed on the element the part names: `<figcaption className={partClass("caption")}>`.
   *
   * Supplied by the renderer rather than composed by the block, because the
   * renderer is the only party that already knows which block is rendering. A
   * block building the class itself would have to repeat its own type, and a
   * block that repeated a NEIGHBOUR'S type would silently wear another block's
   * defaults — a mistake nothing could catch, since the result is a valid class
   * that the compiler happily emits rules for.
   *
   * Returns an empty string for a name the block does not declare, so a typo
   * leaves the element unstyled rather than marked with a class no rule
   * targets. Both are inert; only one of them is greppable.
   */
  partClass: (name: string) => string;
  /**
   * Marks the element that carries a named prop's value, for an editor.
   *
   * Spread onto the element the value is rendered into:
   * `<p {...markProp?.("text")}>`. Absent outside an editor, and a renderer
   * that supplies it returns nothing for a prop the block never declared
   * `inline` — so a published page carries none of this and a block written
   * against an older renderer keeps working.
   *
   * ## Why the BLOCK says where its text is
   *
   * Nothing else can. A quote renders three separate text props into three
   * different nested elements, and the structure it chooses depends on which
   * of them are empty; a heading renders its text inside an anchor when it has
   * a link and directly otherwise. An editor inferring the element from the
   * rendered DOM would be guessing, and guessing WRONG puts an author's typing
   * into a different prop than the one they aimed at.
   *
   * The alternative the field is deliberately avoiding is a second render path
   * for editing — the shape Gutenberg takes, where a block writes `edit` and
   * `save` separately and the two must agree. One renderer draws both the
   * canvas and the published page here, and that property is worth more than
   * the convenience of an editor-only component.
   */
  markProp?: (name: string) => Record<string, string>;
  /**
   * What each bound prop's value is, by prop name, for a block that wants
   * more than the value in `props`.
   *
   * A bound date reaches a text prop as text, formatted for the reader; its
   * entry here is `{ kind: "date", datetime }`, the machine-readable value a
   * block can put in `<time datetime>`. A prop filled from its binding's
   * fallback says so. A prop showing its own value has no entry, and a block
   * with no bound prop receives no `bound` at all.
   *
   * An argument rather than a field of `ctx`, so it comes from the renderer
   * that filled the props and cannot be supplied by a block rebuilding the
   * context its children see.
   *
   * @experimental Settles with the editor's binding controls.
   */
  bound?: Readonly<Record<string, BoundValue>>;
  /**
   * Render one of this block's slots, optionally under a different context.
   *
   * A function rather than a map of already-rendered children, and the
   * difference is what a block can express. Handed finished output, a block can
   * only place it, so a repeater stamps the same picture once per entry and no
   * child inside it can show its own entry's fields. Handed the means to draw,
   * a repeater draws its template once per entry, each time saying which entry
   * this one is for.
   *
   * The gain is not only repeaters. Nothing is rendered until it is asked for,
   * so a Tabs block draws the visible panel and not the three behind it, and a
   * panel that is never shown never runs the queries inside it.
   *
   * Passing a context replaces the block's own for that subtree; omitting it
   * keeps the block's. What a context CONTAINS is the renderer's to say, which
   * is why the item a repeater is iterating is named there rather than here.
   *
   * Named after the same idea in Vue (scoped slots) and Svelte (snippets): a
   * region the parent supplies and the child draws, with values passed in at
   * the moment of drawing.
   *
   * Declared `this: void`, which says what is true: it reads nothing from the
   * object it arrives on. That is what lets a block pull it out of these
   * arguments and call it, which is how every block is written. A plain
   * function-typed property would say the same thing but make the arguments
   * contravariant in the context, and a registry holding blocks of many context
   * types could then hold none of them.
   */
  renderSlot(this: void, name: string, ctx?: C): BlockRenderResult;
  /**
   * Whatever the renderer makes available to a block: a data source, the
   * current locale, a request. Its type is the renderer's to name, not this
   * package's — the engine stays free of both React and any renderer, so it
   * carries the handle without knowing what is on the other end.
   *
   * A block that reads data declares the context it needs
   * (`BlockRenderArgs<MyProps, PageContext>`) and gets it typed. Without this
   * an async block has no way to reach anything, which makes a dynamic block
   * unwritable however many other members the definition has.
   */
  ctx: C;
}

/**
 * A block's rendered output. Opaque here: the engine stores and passes it
 * through without inspecting it, so this package needs no UI dependency.
 *
 * @experimental Re-exported to plugin authors as `@nextlyhq/plugin-sdk/blocks`.
 *   Settles at the end of the engine phase.
 */
export type BlockRenderResult = unknown;

/** An example instance, required so tooling and agents have a worked sample. */
export interface BlockExample<P> {
  props: P;
  slots?: Record<string, BlockNode[]>;
}

/**
 * One block type.
 *
 * `P` is constrained to `object` rather than a string-index record so ordinary
 * named interfaces (which carry no implicit index signature) can describe a
 * block's props without being rewritten.
 *
 * @experimental Re-exported to plugin authors as `@nextlyhq/plugin-sdk/blocks`.
 *   Settles at the end of the engine phase.
 */
export interface BlockDefinition<
  P extends object = Record<string, unknown>,
  C = unknown,
> {
  /** Namespaced, immutable identity, e.g. "core/heading". */
  name: string;
  /** Schema version stamped onto every node of this type. */
  version: number;
  /**
   * Upgrade steps keyed by from-version. A version above 1 requires steps
   * covering every version below it; registration refuses an uncovered bump.
   */
  migrate?: MigrationMap;
  /**
   * Props each upgrade step renames, keyed by from-version
   * (`{ 1: { citeUrl: "href" } }`): applied to a node's props and its bindings
   * before that step runs, so a bound value moves with the prop.
   *
   * @experimental
   */
  renames?: MigrationRenames;
  /**
   * Props each upgrade step drops, keyed by from-version
   * (`{ 1: ["content"] }`): removed once that step has run, with any value
   * bound to them and any component exposure into them, so an upgrade leaves
   * nothing addressing a prop the block no longer has.
   *
   * @experimental
   */
  drops?: MigrationDrops;
  /** Required: what the block is, for docs, the palette, and agents. */
  description: string;
  /** Required: a worked instance, for previews and few-shot prompting. */
  example: BlockExample<P>;
  /**
   * Prop schemas, keyed by the block's own prop names so a typo cannot declare
   * a schema for a prop the block does not have.
   */
  props?: Partial<Record<keyof P & string, PropSchema>>;
  /** Default prop values; also the inference source for the block's prop type. */
  defaultProps?: P;
  /** Prop names whose values are translatable. */
  localized?: (keyof P & string)[];
  /** Shared default styles for every instance of this block type. */
  baseStyles?: NodeStyles;
  /**
   * Elements this block renders INSIDE its root, named so a style can reach
   * one of them.
   *
   * {@link baseStyles} is keyed by block TYPE, so it compiles to one rule on
   * one class. A block that draws more than one element — a figure wrapping an
   * image and a caption, a list wrapping its items — can put that class on the
   * root or on one child and has no third option, so every element but the one
   * holding it is unstyleable. These are the others.
   *
   * NAMED rather than written as selectors at the point of use, so a block may
   * change what it renders without invalidating styles addressed to it: the
   * name is the contract and the selector is the current implementation of it.
   * That is the same trade `::part()` makes, and the reason it is a closed set
   * the block publishes rather than an open selector anyone may write — an open
   * one couples every stored style to markup the block is otherwise free to
   * change.
   */
  parts?: Readonly<Record<string, BlockPart>>;
  /**
   * The space this block puts between the blocks in its slots: a literal
   * length, the number `0` (which the catalog's `gap` also takes), or a
   * `{ $token }` reference. A literal must be one both a margin and `gap`
   * take, so not negative, not `auto` or `normal`, and a single length;
   * registration refuses anything else.
   *
   * Declared by containers, never as a margin on the blocks they hold. A block
   * carries no outer margin of its own, so the space between two blocks belongs
   * to whatever holds them; the compiler writes it as a top margin on every
   * child after the first, and as `gap` once the container is made flex or
   * grid. In block flow an author's top margin on a child replaces it; under
   * flex or grid the gap stays and that margin adds to it, as CSS margins do.
   * A gap set on the container itself (its own, a shared style's or a look's)
   * replaces this one in either layout (`style/flow-gap`).
   */
  childGap?: string | 0 | TokenRef;
  /**
   * Declared when this block needs JavaScript in the browser to do its job.
   *
   * NOT a hydration mechanism, and deliberately not one. React already decides
   * what ships: a module carrying `"use client"` is bundled for the browser and
   * one without it is not, so a block that needs interactivity becomes a client
   * component and a block that does not costs nothing. Re-implementing that
   * here would be a second answer to a question already answered.
   *
   * What no existing mechanism can answer is this one: **given a stored page,
   * does it contain an interactive block?** `"use client"` is a fact about a
   * MODULE, visible to a bundler. A page is stored as JSON naming block TYPES,
   * and the engine has no bundler and no DOM — so nothing reading a document
   * can tell an interactive block from an inert one without importing every
   * block in the library and inspecting how it was compiled.
   *
   * A `reason` rather than a bare `true`, because the value of this field is
   * read by people: an editor warning an author what a block costs, and a
   * reviewer asking whether the interactivity is worth it. A boolean records
   * that somebody opted in and nothing about whether they should have.
   */
  island?: BlockIsland;
  /** Named child regions; only container blocks declare these. */
  slots?: Record<string, SlotSpec>;
  /**
   * The only block names this block may be a DIRECT child of. Omitted means
   * anywhere.
   *
   * The child's half of a nesting rule, and the counterpart to `SlotSpec.allow`
   * rather than a restatement of it. A slot's allow-list is the PARENT saying
   * what it will hold; this is the CHILD saying where it makes sense. Neither
   * implies the other: a slot naming a type must not confine that type to it,
   * and a block that is meaningless outside one parent has to say so itself,
   * because no parent can be made to speak for a block it has never heard of.
   *
   * Named after the same field in Gutenberg's block metadata, which reaches the
   * identical split — its `core/column` declares `parent: ["core/columns"]`.
   */
  parent?: readonly string[];
  /** Style capabilities this block opts into. */
  supports?: BlockSupports;
  /**
   * Declared by a block that can really be disabled: one that renders a
   * control a visitor may be unable to press, such as a `<button>` with the
   * `disabled` attribute. Only such a block may store values for the
   * `disabled` style state; validation refuses them on any other, and the
   * editor offers the state only here.
   *
   * Declared, not guessed from the markup, because a link can't be disabled
   * on the web: a block that sometimes renders an `<a>` still declares this
   * when its other form is a real button, and the compiled `:disabled` rule
   * simply never matches the link.
   *
   * @experimental
   */
  mayBeDisabled?: boolean;
  /**
   * The replaced content this block renders, where it renders one: a
   * picture, a video or an embedded frame. That is where a picture's settings
   * (how it fits its box, its focal point) have an effect.
   *
   * Read where no page has drawn the block to look at: a style edited on its
   * own judges what a block of this type renders by it. A block on the page
   * is judged by what it draws there, whatever this says.
   *
   * @experimental Settles once a block outside the core library declares it.
   */
  replacedContent?: BlockReplacedContent;
  /**
   * Renders the block. May be async.
   *
   * Declared as a method so parameter checking stays bivariant: a registry
   * holds definitions of many different prop shapes, and each is only ever
   * called with its own props, so requiring strict contravariance here would
   * make a typed definition unassignable to the heterogeneous collection
   * without buying any safety.
   */
  render(args: BlockRenderArgs<P, C>): BlockRenderResult;
  /**
   * Whether these props guarantee the block draws nothing, decided WITHOUT
   * rendering.
   *
   * A block that draws nothing still costs a reader something: the stylesheet
   * carries its rules, and a rule may name a URL, so an empty block can make a
   * request on behalf of markup that never appears. A renderer can already tell
   * that an unregistered or un-upgradable node will not draw, but only the block
   * knows that `core/image` with no source is the same case.
   *
   * Answering is optional, and a block that does not is assumed to draw. That
   * is the safe default in the expensive direction: shipping unused rules wastes
   * bytes, while withholding the rules of a block that DOES draw ships it
   * unstyled, which is a visibly broken page.
   *
   * Must be PURE and SYNCHRONOUS. It is consulted before any render, on the
   * stored props alone, at a point where no context, no data access and no
   * awaiting exist. A caller treats a thrown or non-boolean answer as "draws",
   * so a mistake here degrades to the current behaviour rather than to a
   * missing stylesheet.
   *
   * Declared `this: void` for the same reason `renderSlot` is: it reads nothing
   * from the definition it arrives on, and saying so is what lets a caller pull
   * it out and call it without binding. Kept as a METHOD signature so parameter
   * checking stays bivariant, which is what allows a definition typed against
   * its own props to sit in a registry of many prop shapes.
   */
  rendersNothing?(this: void, props: P): boolean;
  /**
   * What this block is as HTML content for these props, and what it lets sit
   * beneath it: a Card with its link on is interactive and refuses anything
   * interactive inside it; a Section rendered as a footer refuses another
   * footer. The editor and the server both read it through the one placement
   * rule, so a block whose settings change its HTML is judged by what it
   * renders, not by its name.
   *
   * Optional. A block that declares nothing is flow content accepting flow
   * content, which is what it was treated as before this existed.
   *
   * Pure and synchronous, like {@link BlockDefinition.rendersNothing}, and for
   * the same reasons; a throw or a malformed answer is read as undeclared.
   *
   * @experimental Settles with the editor's placement rule.
   */
  contentModel?(this: void, props: P): ContentModel;
  /**
   * What this block contributes to the page's metadata when the entry's own
   * SEO fields are blank.
   *
   * Declared by the BLOCK rather than derived by reading prop names, because
   * only the block knows which of its props is a title and which is body text.
   * A deriver that guessed from names would work for the core library and go
   * silent for every contributed block — the wrong way round, since a page
   * built mostly from third-party blocks is exactly the one with nothing else
   * to fall back on.
   *
   * Pure and synchronous by design. It runs during metadata generation, once
   * per node until each field is filled, so a definition that fetched here
   * would put a network call between a crawler and the page title. An image is
   * returned as a media id or a URL and resolved by the caller, which is what
   * keeps it that way.
   *
   * `read.bound` names what each bound prop holds, as the block's render is
   * given it, so the metadata offers the picture the page draws.
   */
  seo?(props: P, read?: BlockSeoRead): BlockSeoContribution | undefined;
  /**
   * Slots this block may decline to render for some props.
   *
   * @internal NOT part of the stable block-authoring surface yet — deliberately
   * absent from `@nextlyhq/plugin-sdk`, because the shape a block author should
   * write is a freeze decision rather than one to settle mid-review. It exists
   * now because a CORE block needs it: `core/collection-loop` draws its children
   * only when a query returns rows, and a reader of the stored document cannot
   * tell whether it did.
   *
   * Consumed by anything deriving page-level facts from a document without
   * rendering it. Such a reader must skip these slots: their contents may not
   * reach the page, and describing a page by content it does not contain
   * publishes that content off-site.
   *
   * This closes the class for the core library only. A contributed block that
   * renders conditionally and declares nothing still contributes, and nothing
   * outside the block can detect that — which is why the general answer is an
   * API question rather than a walk question.
   */
  conditionalSlots?: readonly string[];
  /**
   * The block types this block can be turned into, each with how: keyed by
   * the target's name (`"core/heading"`), so the editor offers "Turn into" for
   * exactly these and the engine's `turnInto` operation carries out the one
   * chosen (see `turn-into`).
   *
   * Declared by the block being turned, because only it knows what its props
   * mean: a passage of rich text becomes a heading's words, a heading's level
   * a heading inside a passage. What every block keeps whatever its type (its
   * name, styles, classes, visibility and conditions) is the operation's to
   * carry, not each converter's.
   *
   * @experimental Settles with the editor's "Turn into".
   */
  converters?: Readonly<Record<string, BlockConverter<P>>>;
  /** Editor-only metadata; never serialized. */
  editor?: BlockEditorMeta<P>;
}

/**
 * How one block turns into another type: the target's props from this
 * block's, and where each of this block's bound props lands.
 *
 * @experimental Settles with the editor's "Turn into".
 */
export interface BlockConverter<P extends object = Record<string, unknown>> {
  /**
   * Which target prop each of this block's props becomes, by name: `{ text:
   * "content" }`. A binding on a prop named here moves to that target prop
   * when the target prop can show what the binding fills (the same kind of
   * value); any other binding is removed.
   */
  readonly carries?: Readonly<Record<string, string>>;
  /**
   * The target's props for these props, with what is lost said in a short
   * sentence for the author ("Bold and links are removed"), or why this block
   * cannot be turned as it stands. Pure and synchronous: it runs when a menu
   * opens, to say what each choice would do.
   *
   * `context.bound` names this block's props a field fills: their stored
   * value is only what shows when the field is empty, which matters to a
   * converter that would put something around it.
   */
  convert(
    this: void,
    props: P,
    context?: BlockConversionContext
  ): BlockConversion;
}

/**
 * What a converter is told beyond the props.
 *
 * @experimental Settles with the editor's "Turn into".
 */
export interface BlockConversionContext {
  /** This block's props a binding fills. */
  readonly bound: readonly string[];
}

/**
 * What a converter answers: the target's props and what is lost, or a refusal
 * in words an author reads.
 *
 * @experimental Settles with the editor's "Turn into".
 */
export type BlockConversion =
  | {
      readonly props: Record<string, unknown>;
      /** What the target cannot hold and is removed, said for the author. */
      readonly dropped?: string;
    }
  | { readonly refused: string };

/**
 * What a block's `seo` is told about the props it is asked with.
 *
 * @experimental Settles with the editor's binding controls.
 */
export interface BlockSeoRead {
  /** What each bound prop holds, by prop name, as its render is given it. */
  readonly bound?: Readonly<Record<string, BoundValue>>;
}

/**
 * A block's offer toward the page's metadata.
 *
 * Every field optional and independent: a heading knows a title and nothing
 * else, an image knows a picture and nothing else, and the deriver fills each
 * from the first block that answers for it.
 */
export interface BlockSeoContribution {
  /** Page title, e.g. a heading's text. */
  title?: string;
  /** Description text, e.g. the opening paragraph. */
  description?: string;
  /**
   * Where the page's picture may come from, best first.
   *
   * A list because a block can hold more than one answer and they are not
   * equally good: an image block carries a media id AND a directly-typed URL,
   * renders the resolved media when it can and falls back to the URL when it
   * cannot. Offering only the first makes a link preview disagree with the
   * page whenever the media record is missing; offering only the last ignores
   * the resolved one.
   */
  image?: BlockSeoImage | readonly BlockSeoImage[];
}

/**
 * One place a page's picture may come from, saying WHICH KIND it is.
 *
 * Tagged rather than left as a bare string, because the kind cannot be
 * recovered from the text. A media id is a UUID and a URL is anything a
 * renderer will accept as a source — which includes a bare word, a relative
 * path, and a UUID. Every predicate that tried to tell them apart was wrong
 * about some value a block renders perfectly well: it sent a renderable source
 * to a media lookup that missed, or passed a real id through unresolved.
 *
 * The block already knows, because it read the value out of a `mediaId` prop or
 * a `src` prop. Saying so costs nothing and removes the guess entirely.
 *
 * A plain string means a URL — the safe reading, since a wrong URL renders a
 * broken image while a wrong media lookup silently drops the picture.
 */
export type BlockSeoImage = string | { media: string } | { url: string };

/**
 * What an author calls one of a select's options: its `optionLabels` entry,
 * or the option itself.
 *
 * One rule for every surface that names a choice, the block's inspector and a
 * component field a placement edits, so the two never offer one choice in two
 * spellings.
 */
export function optionLabel(schema: PropSchema, option: string): string {
  const named = schema.optionLabels;
  if (typeof named !== "object" || named === null) return option;
  const given = (named as Record<string, unknown>)[option];
  return typeof given === "string" && given.trim() !== "" ? given : option;
}

/**
 * Declare a block type. Returns the definition unchanged — its job is to bind
 * the prop type once so `props`, `example`, `defaultProps`, and `render` are
 * checked against each other at author time. Shape rules that need runtime
 * data (name format, version/migration coverage, support keys) are enforced
 * when the block is registered.
 *
 * @experimental Re-exported to plugin authors as `@nextlyhq/plugin-sdk/blocks`.
 *   The definition shape settles at the end of the engine phase, so a
 *   contributed block may need changes until then. The tag lives here because
 *   this declaration is what an author's editor resolves to; the SDK's own
 *   re-export is collapsed to one line by its declaration bundler, which drops
 *   the comments attached to it.
 */
export function defineBlock<P extends object, C = unknown>(
  definition: BlockDefinition<P, C>
): BlockDefinition<P, C> {
  return definition;
}

/**
 * The prop type of a block definition.
 *
 * @experimental Re-exported to plugin authors as `@nextlyhq/plugin-sdk/blocks`.
 *   Settles at the end of the engine phase.
 */
export type InferBlockProps<D> = D extends BlockDefinition<infer P> ? P : never;

/**
 * A block definition with its prop typing erased.
 *
 * `BlockDefinition<P>` uses `P` both to produce values (`example`,
 * `defaultProps`) and to consume them (`render`), so it is invariant in `P` —
 * `BlockDefinition<{ text: string }>` is deliberately NOT assignable to
 * `BlockDefinition<Record<string, unknown>>`. Collections that hold many block
 * types (the registry above all) accept this erased shape instead, so a fully
 * typed definition can be registered without discarding its prop types at the
 * definition site.
 *
 * The prop-consuming members widen to `object` and are declared as methods, so
 * this type works in both directions: any typed definition is assignable to it
 * (bivariant parameter checking), and a consumer holding a stored node can
 * still call `render` with that node's runtime props. Narrowing them
 * to `never` would make the collection accept definitions it could never use.
 *
 * @experimental Re-exported to plugin authors as `@nextlyhq/plugin-sdk/blocks`.
 *   Settles at the end of the engine phase.
 */
export interface AnyBlockDefinition
  extends Omit<
    BlockDefinition,
    | "example"
    | "defaultProps"
    | "props"
    | "localized"
    | "render"
    | "rendersNothing"
    | "contentModel"
    | "seo"
    | "converters"
  > {
  example: { props: object; slots?: Record<string, BlockNode[]> };
  defaultProps?: object;
  props?: Partial<Record<string, PropSchema>>;
  localized?: string[];
  render(args: BlockRenderArgs<object, unknown>): BlockRenderResult;
  rendersNothing?(this: void, props: object): boolean;
  /** Widened for the reason `rendersNothing` is: read with stored props. */
  contentModel?(this: void, props: object): ContentModel;
  /**
   * Widened for the same reason as the members above, and it was the one member
   * that was missed.
   *
   * Inherited unwidened, `seo` kept `BlockDefinition`'s default prop type, so a
   * definition built by `defineBlock<CardProps>` carried
   * `(props: CardProps) => ...` against this type's
   * `(props: Record<string, unknown>) => ...`. Neither direction is assignable —
   * an interface without an index signature is not a `Record<string, unknown>`,
   * and a `Record<string, unknown>` is not a `CardProps` — so bivariance had
   * nothing to fall back on, and EVERY typed definition was rejected by
   * `registerBlocks` whether or not it contributed any SEO at all.
   */
  seo?(props: object, read?: BlockSeoRead): BlockSeoContribution | undefined;
  /** Widened for the reason `rendersNothing` is: converted from stored props. */
  converters?: Readonly<Record<string, BlockConverter<object>>>;
}
