"use client";

/**
 * Rich Text Input Component
 *
 * A Lexical-based rich text editor that integrates with React Hook Form.
 * Provides WYSIWYG editing with support for headings, lists, links, code,
 * tables, video embeds, galleries, collapsible sections, and more.
 *
 * The editor stores its state as JSON, allowing for flexible serialization
 * and future conversion to HTML/Markdown as needed.
 *
 * @module components/entries/fields/special/RichTextInput
 * @since 1.0.0
 */

import { HorizontalRuleExtension } from "@lexical/extension";
import { HistoryExtension } from "@lexical/history";
import { TRANSFORMERS } from "@lexical/markdown";
import { AutoLinkPlugin } from "@lexical/react/LexicalAutoLinkPlugin";
import { CheckListPlugin } from "@lexical/react/LexicalCheckListPlugin";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
// Lexical core
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { LexicalExtensionComposer } from "@lexical/react/LexicalExtensionComposer";
import { LinkPlugin } from "@lexical/react/LexicalLinkPlugin";
import { ListPlugin } from "@lexical/react/LexicalListPlugin";
import { MarkdownShortcutPlugin } from "@lexical/react/LexicalMarkdownShortcutPlugin";
import { OnChangePlugin } from "@lexical/react/LexicalOnChangePlugin";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import { TablePlugin } from "@lexical/react/LexicalTablePlugin";
// Lexical nodes
// Types
import type {
  EditorState,
  LexicalEditor,
  SerializedEditorState,
} from "lexical";
import {
  $createParagraphNode,
  $getRoot,
  CLEAR_HISTORY_COMMAND,
  configExtension,
  defineExtension,
} from "lexical";
import type { RichTextFieldConfig } from "nextly/config";
import type { JSX, RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  useController,
  type Control,
  type FieldValues,
  type Path,
} from "react-hook-form";

import { cn } from "@admin/lib/utils";

// Custom nodes
import { CodeHighlightPlugin } from "./CodeHighlightPlugin";
import { DraggableBlockMenuPlugin } from "./DraggableBlockMenuPlugin";
import { offersRichTextFeature } from "./rich-text-features";
import {
  RICH_TEXT_NODES,
  RICH_TEXT_THEME as editorTheme,
} from "./rich-text-kit";
import { AUTO_LINK_MATCHERS, isLinkUrl } from "./rich-text-links";
// Local plugins
import { RichTextButtonGroupPlugin } from "./RichTextButtonGroupPlugin";
import { RichTextButtonLinkPlugin } from "./RichTextButtonLinkPlugin";
import { RichTextCollapsiblePlugin } from "./RichTextCollapsiblePlugin";
import { RichTextGalleryPlugin } from "./RichTextGalleryPlugin";
import { RichTextLinkPlugin } from "./RichTextLinkPlugin";
import { RichTextMediaPlugin } from "./RichTextMediaPlugin";
import { RichTextTablePlugin } from "./RichTextTablePlugin";
import { RichTextToolbar } from "./RichTextToolbar";
import { RichTextVideoPlugin } from "./RichTextVideoPlugin";
import { SlashCommandPlugin } from "./SlashCommandPlugin";
import { TableActionMenuPlugin } from "./TableActionMenuPlugin";

// ============================================================
// Types
// ============================================================

export interface RichTextInputProps<
  TFieldValues extends FieldValues = FieldValues,
> {
  name: Path<TFieldValues>;
  field: RichTextFieldConfig;
  control: Control<TFieldValues>;
  disabled?: boolean;
  readOnly?: boolean;
  className?: string;
}

// ============================================================
// Theme Configuration
// ============================================================

// ============================================================
// External value sync
// ============================================================

/** Update tag marking editor updates applied FROM the form value, so the change
 *  handler can tell them apart from the user's own edits. */
const EXTERNAL_SYNC_TAG = "external-value-sync";

/**
 * Undo history as the field has always had it: entries typed within a second
 * of each other merge into one undo step. `HistoryPlugin` merged over 1000ms
 * by default and `HistoryExtension` merges over 300ms, so the delay is stated
 * rather than left to whichever default is in force.
 */
const FIELD_HISTORY = configExtension(HistoryExtension, { delay: 1000 });

/**
 * The matchers `AutoLinkPlugin` is handed (it takes a mutable list), as ONE
 * array for every render. The plugin registers them again whenever the array
 * changes, and registering marks every text in the editor as changed: given a
 * new array per render, each redraw of the form while the author was in
 * another field made an editor update, which put the caret the editor still
 * held back into the page and took the focus, and the next keys, with it.
 */
const FIELD_LINK_MATCHERS = [...AUTO_LINK_MATCHERS];

/**
 * Whether `value` is the editor's own last emission coming back through the
 * form: the very object it handed over, or, while that emission still awaits
 * its echo, a value with exactly its content.
 *
 * react-hook-form hands `useController` a deep copy of the form's values after
 * every change, so the echo arrives as a NEW object, and identity alone took
 * it for an external value: the history reset in the sync plugin then ran
 * after every edit and left nothing to undo. Content is trusted only for the
 * emission still awaited, because the echo is the next value the field
 * receives; a value that matches content when nothing is awaited (another
 * language's freshly seeded, byte-identical translation) is still external.
 */
function isOwnEcho(
  value: unknown,
  lastEmitted: unknown,
  awaited: string | null
): boolean {
  if (value === lastEmitted) return true;
  return (
    awaited !== null && Boolean(value) && JSON.stringify(value) === awaited
  );
}

/**
 * Show `incoming` (a serialized document) in the editor, or the empty document
 * when there is none or it cannot be loaded.
 *
 * A stored value can be corrupted or reference a node type that is no longer
 * registered. Lexical reports a value it cannot parse through the editor's
 * `onError` and hands back an empty or partly built state rather than
 * throwing, and `setEditorState` no longer throws on an empty state either: it
 * reports that through `onError` too and drops the update, so the editor would
 * go on showing the PREVIOUS document. So failure is read from `onError`
 * having been called during the parse, and an unparseable value is never set.
 * The empty document, not the previous one: saving from the previous document
 * would write that content into this language.
 */
function loadExternalValue(
  editor: LexicalEditor,
  incoming: string | null,
  reportedErrorRef: RefObject<boolean>
): void {
  if (incoming) {
    try {
      reportedErrorRef.current = false;
      const parsed = editor.parseEditorState(incoming);
      if (!reportedErrorRef.current && !parsed.isEmpty()) {
        editor.setEditorState(parsed, { tag: EXTERNAL_SYNC_TAG });
        return;
      }
    } catch (error) {
      console.error(
        "[RichTextInput] Failed to load external editor value:",
        error
      );
    }
  }
  // No stored value for this language (or an unloadable one): show an empty
  // document (one empty paragraph — Lexical's canonical empty state).
  editor.update(
    () => {
      const root = $getRoot();
      root.clear();
      root.append($createParagraphNode());
    },
    { tag: EXTERNAL_SYNC_TAG }
  );
}

/**
 * Load external form-value changes into the editor. Lexical only reads the root extension's
 * `$initialEditorState` once, so without this a `form.reset(...)` — a content-language
 * switch or a version restore — swaps every controlled input's value while the editor keeps
 * displaying the first-mounted content (and a save from that stale screen would overwrite the
 * other language's translation with it).
 *
 * The editor's own typing echoing back is recognized ({@link isOwnEcho}) and never
 * re-applied — the caret is left alone while the user types. `lastAppliedRef` (serialized)
 * additionally skips re-APPLYING an external value whose content the editor already shows,
 * while the history reset below still runs for it.
 */
function ExternalValueSyncPlugin({
  value,
  lastAppliedRef,
  lastEmittedValueRef,
  awaitingEchoRef,
  reportedErrorRef,
}: {
  value: unknown;
  lastAppliedRef: RefObject<string | null>;
  lastEmittedValueRef: RefObject<unknown>;
  /** The serialized emission whose echo has not come back yet. */
  awaitingEchoRef: RefObject<string | null>;
  /** Set by the editor's `onError`; see {@link loadExternalValue}. */
  reportedErrorRef: RefObject<boolean>;
}): null {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    const awaited = awaitingEchoRef.current;
    const echo = isOwnEcho(value, lastEmittedValueRef.current, awaited);
    awaitingEchoRef.current = null;
    lastEmittedValueRef.current = value;
    if (echo) return;

    // A locale's freshly-seeded translation is byte-identical to the default locale's
    // content, so "the value did not change" must not be inferred from content equality —
    // only re-APPLYING is skipped for identical content; the history reset still runs.
    const incoming = value ? JSON.stringify(value) : null;
    if (incoming !== lastAppliedRef.current) {
      lastAppliedRef.current = incoming;
      loadExternalValue(editor, incoming, reportedErrorRef);
    }
    // An external value replaces the whole document (another language's content, a restored
    // version), so the undo stack must not bridge it: an undo would resurrect the PREVIOUS
    // document into this one and a save would persist it there. Runs even when the content
    // is identical (the seeded-translation case above) — the documents are still distinct.
    editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
  }, [
    value,
    editor,
    lastAppliedRef,
    lastEmittedValueRef,
    awaitingEchoRef,
    reportedErrorRef,
  ]);
  return null;
}

// ============================================================
// Component
// ============================================================

export function RichTextInput<TFieldValues extends FieldValues = FieldValues>({
  name,
  field,
  control,
  disabled = false,
  readOnly = false,
  className,
}: RichTextInputProps<TFieldValues>): JSX.Element {
  const {
    field: { value, onChange },
  } = useController({
    name,
    control,
    defaultValue: null as TFieldValues[Path<TFieldValues>],
  });

  // Whether the editor reported a problem since the sync plugin last cleared
  // it: how that plugin learns a value could not be parsed (see there).
  const reportedErrorRef = useRef(false);

  // The editor's root extension, built ONCE for the component's life. The
  // composer recreates the editor whenever this object changes, so it is held
  // in state rather than memoized on props: the content, name and editability
  // as of MOUNT are what the editor starts from, as `LexicalComposer` read its
  // `initialConfig` once. Later values are handled by OnChangePlugin and
  // ExternalValueSyncPlugin, and the plugins and toolbar follow `disabled`.
  const [extension] = useState(() =>
    defineExtension({
      name: "@nextlyhq/admin/RichTextInput",
      namespace: name,
      theme: editorTheme,
      // The SHARED list, not a copy. Two lists agree the day they are written
      // and diverge the day one gains a node, and neither side raises anything
      // because an unregistered node is a rendering outcome, not an error.
      nodes: [...RICH_TEXT_NODES],
      editable: !disabled && !readOnly,
      // Logged rather than rethrown (the extension default), so one bad update
      // costs that update and not the form around it; recorded as well, for
      // the sync plugin's parse.
      onError: (error: Error) => {
        reportedErrorRef.current = true;
        console.error("[RichTextInput] Lexical error:", error);
      },
      $initialEditorState: value
        ? JSON.stringify(value as SerializedEditorState)
        : undefined,
      // Undo and redo, whose state the toolbar reads from this extension's
      // signals, and the horizontal rule's insert command and click-to-select.
      dependencies: [FIELD_HISTORY, HorizontalRuleExtension],
    })
  );

  // The serialized state the editor last held, whatever its origin (the user's edits or an
  // applied external value). The sync plugin uses this to skip re-applying content the
  // editor already shows. Seeded with the mount value (the root extension loaded it).
  const lastAppliedRef = useRef<string | null>(
    value ? JSON.stringify(value) : null
  );
  // The exact object the editor last handed to the form via onChange (or the mount value):
  // the sync plugin's echo detector. Object identity distinguishes the editor's own
  // emission coming back (same reference) from a form reset (react-hook-form clones reset
  // values, so those always arrive as new references).
  const lastEmittedValueRef = useRef<unknown>(value);
  // The serialized form of the editor's last emission until its echo comes
  // back; the sync plugin matches the echo by content with it (see there).
  const awaitingEchoRef = useRef<string | null>(null);

  const handleChange = useCallback(
    (editorState: EditorState, _editor: unknown, tags: Set<string>) => {
      const serializedState = editorState.toJSON();
      // Record what the editor now holds (possibly normalized by Lexical) BEFORE
      // notifying the form, so the echo of this value never re-applies.
      const serialized = JSON.stringify(serializedState);
      lastAppliedRef.current = serialized;
      // An update applied FROM the form value must not be pushed back into the form:
      // clearing for an untranslated language would otherwise overwrite the form's
      // `null` with an empty document, marking that language as "translated".
      if (tags.has(EXTERNAL_SYNC_TAG)) return;
      lastEmittedValueRef.current = serializedState;
      awaitingEchoRef.current = serialized;
      onChange(serializedState);
    },
    [onChange]
  );

  const isEditable = !disabled && !readOnly;
  // The toolbar's own reading of `features`, so the links made by themselves
  // are made only where the toolbar offers the way to remove one.
  const offersLinks = offersRichTextFeature(field.features, "link");
  const placeholder = field.admin?.placeholder ?? "Start writing...";
  const [editorAnchor, setEditorAnchor] = useState<HTMLDivElement | null>(null);

  return (
    <div
      className={cn(
        "relative rounded-md  border border-input bg-background",
        !isEditable && "bg-primary/5 cursor-not-allowed",
        className
      )}
      data-richtext-editor
    >
      {/* `contentEditable={null}`: the editable surface is the one
          RichTextPlugin renders below, with its label and placeholder. */}
      <LexicalExtensionComposer extension={extension} contentEditable={null}>
        {/* Toolbar, omitted rather than disabled when the field cannot be
            edited. A row of dead controls advertises actions that are not
            available, costs a band of vertical space on every read-only
            field, and reaches assistive technology as a toolbar with a dozen
            unusable buttons. The other structured inputs already drop their
            controls this way; this one greyed them instead. */}
        {isEditable ? (
          <div className="sticky top-16 z-20 rounded-t-md border-b border-input bg-background shadow-sm">
            <RichTextToolbar features={field.features} />
          </div>
        ) : null}

        {/* Main editor area */}
        <div className="relative" ref={setEditorAnchor}>
          <div
            className={
              isEditable
                ? "max-h-[60vh] overflow-y-auto overscroll-contain"
                : undefined
            }
          >
            <RichTextPlugin
              contentEditable={
                <ContentEditable
                  className={cn(
                    "min-h-[200px] pt-8 pl-12 pr-4 pb-4 outline-none prose prose-sm dark:prose-invert max-w-none",
                    !isEditable && "cursor-not-allowed opacity-60"
                  )}
                  aria-label={field.label || name}
                  aria-describedby={
                    field.admin?.description ? `${name}-description` : undefined
                  }
                />
              }
              placeholder={
                <div className="absolute top-8 left-12 text-muted-foreground pointer-events-none select-none">
                  {placeholder}
                </div>
              }
              ErrorBoundary={LexicalErrorBoundary}
            />
          </div>
        </div>

        {/* Core Plugins. Undo history comes from the root extension. */}
        <OnChangePlugin onChange={handleChange} ignoreSelectionChange />
        {/* Follows external form-value changes (locale switch, version restore). */}
        <ExternalValueSyncPlugin
          value={value}
          lastAppliedRef={lastAppliedRef}
          lastEmittedValueRef={lastEmittedValueRef}
          awaitingEchoRef={awaitingEchoRef}
          reportedErrorRef={reportedErrorRef}
        />
        <ListPlugin />
        <CheckListPlugin />
        {/* A link points only where a reader can be taken, and pasting an
            address over selected text links it. Addresses typed or pasted
            into the text become links by themselves. Both only on a field
            that offers links: one whose toolbar leaves the link out gets no
            link made for it either, which it would have no way to remove. */}
        <LinkPlugin validateUrl={offersLinks ? isLinkUrl : undefined} />
        {offersLinks ? <AutoLinkPlugin matchers={FIELD_LINK_MATCHERS} /> : null}
        <MarkdownShortcutPlugin transformers={TRANSFORMERS} />
        <CodeHighlightPlugin />
        <TablePlugin />
        <TableActionMenuPlugin disabled={!isEditable} />

        {/* Custom Plugins */}
        <RichTextLinkPlugin disabled={!isEditable} />
        <RichTextMediaPlugin disabled={!isEditable} />
        <RichTextVideoPlugin disabled={!isEditable} />
        <RichTextButtonLinkPlugin disabled={!isEditable} />
        <RichTextButtonGroupPlugin disabled={!isEditable} />
        <RichTextTablePlugin disabled={!isEditable} />
        <RichTextCollapsiblePlugin disabled={!isEditable} />
        <RichTextGalleryPlugin disabled={!isEditable} />
        <SlashCommandPlugin disabled={!isEditable} />
        {editorAnchor && (
          <DraggableBlockMenuPlugin
            disabled={!isEditable}
            anchorElem={editorAnchor}
          />
        )}
      </LexicalExtensionComposer>
    </div>
  );
}

// ============================================================
// Exports
// ============================================================
