/**
 * The document format's constants, with nothing behind them.
 *
 * The package root re-exports the whole engine — validator, migrations, style
 * compiler — and the style compiler carries a CSS parser. A consumer that only
 * needs to know which document kinds exist, or how deep a document may nest,
 * pays for all of it: importing four constants through the root barrel grew one
 * dependent's bundle from 53,685 to 204,524 bytes, none of it reachable.
 *
 * This entry point exists so that cost is opt-in. It re-exports values that are
 * plain data and pulls in no parser, no validator and no compiler, so a
 * generator, a schema publisher or an agent can read the format's vocabulary
 * without loading the machinery that enforces it.
 *
 * **Nothing here may import anything with a runtime dependency.** The whole
 * value of the entry point is what it does NOT reach, and one convenient import
 * would undo it silently — the bundle grows, and nothing fails.
 *
 * @module format
 */

export {
  // The map, not only the key list. A consumer that republishes the format has
  // to state each variant's own required fields, and deriving them from the key
  // list alone is impossible — so the fields would be written out a second time
  // and could then disagree with the type built from this map.
  BINDING_FORMAT_SHAPES,
  BINDING_FORMAT_TYPES,
  BINDING_SOURCES,
  type BindingFormatType,
  type BindingSource,
  COMPONENT_INSTANCE_TYPE,
  type ComponentInstanceProps,
  DEFAULT_BINDING_SOURCE,
  isBindingSource,
  // The rule for a valid `BlockNode.type`, beside the types it constrains. This
  // entry exports `BlockNode`, so a generator or schema publisher reading the
  // format from here decides what a type may be — and deciding it independently
  // is how a manifest comes to accept a name registration and compilation
  // refuse. Exported as the predicate AND the cap: a JSON Schema cannot call a
  // function, so a publisher emitting `maxLength` needs the number.
  isBlockType,
  MAX_BLOCK_TYPE_LENGTH,
  DOCUMENT_FORMAT_VERSION,
  DOCUMENT_KINDS,
  // The bounds of a document's own metadata, for a schema publisher to state
  // as `maxItems` and `maxLength`: the numbers a save refuses beyond.
  MAX_SEO_SEGMENTS,
  MAX_SEO_TEXT_LENGTH,
  type DocumentFormatVersion,
  type DocumentKind,
  STYLE_STATES,
  type StyleState,
} from "./document";

export {
  DEFAULT_MAX_DOCUMENT_BYTES,
  MAX_DEPTH,
  MAX_NODES,
  documentBytes,
  // What `documentBytes` REFUSES with, by the same rule as the types below: an
  // entry point that exports a function without the error it throws leaves a
  // consumer unable to tell that refusal from a defect of its own, or to name
  // the threshold it hit, without reaching past this entry to the root — which
  // is the coupling this parser-free entry exists to prevent.
  ForestTooLargeError,
  // `MAX_SERIALIZED_VALUES` and not `MAX_VALUE_PARTS`: `countNodes` and
  // `treeDepth` are not published here, so the structural ceiling bounds nothing
  // a caller of this entry can reach, and naming it would advertise a threshold
  // they cannot hit.
  MAX_SERIALIZED_VALUES,
} from "./limits";

export { measureBytes, surveyDocument } from "./measure-bytes";
// The types those signatures NAME. An entry point that exports a function whose
// parameter or return type it does not export is one a consumer cannot write
// against without reaching past it — which is the coupling this entry exists to
// avoid.
export type { DocumentSurvey, SurveyLimits } from "./measure-bytes";
export type { BlockDocument, BlockNode, BlockOrigin } from "./document";
export { isPlainRecord } from "./plain-record";

export {
  RESERVED_OPERATION_NAMES,
  isReservedOperationName,
  type ReservedOperationName,
} from "./operations";

// The binding vocabulary: which field types bind to which prop types. Plain
// tables and pure functions with no imports, so it belongs behind this entry,
// and the CMS's field catalog republishes it from here rather than keeping a
// table of its own, without loading the root's parser.
export {
  BINDABLE_KINDS,
  bindablePropTypeOf,
  bindingKindOf,
  canBindFieldToProp,
  FIELD_TYPE_BINDING_KIND,
  STORAGE_PRIMITIVE_AS_FIELD_TYPE,
  type BindablePropType,
  type BindingEndpoint,
  type BindingFieldType,
  type BindingValueKind,
  type FieldStoragePrimitive,
  type StorageFieldType,
} from "./binding-vocabulary";

// Which stored rich-text nodes are links a reader follows. One predicate with
// no imports, so a reader that may not load the root (a plugin, through the
// SDK) asks the same rule the renderers do.
export { isFollowedLink } from "./rich-text-link";

// Which ids a video provider plays, asked before an id is placed in a player
// address. No imports, so the CMS's HTML and the page renderer's provider table
// read one rule, and a crafted id carries no path or query to the provider.
export { isVideoId, isVimeoVideoId, isYouTubeVideoId } from "./rich-text-video";
