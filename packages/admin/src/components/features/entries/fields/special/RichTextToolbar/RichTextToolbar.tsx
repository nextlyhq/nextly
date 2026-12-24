/**
 * Rich Text Toolbar Component
 *
 * A toolbar for the Lexical rich text editor providing formatting controls.
 * Features active state tracking for visual feedback and tooltips with keyboard shortcuts.
 *
 * Must be rendered inside a LexicalComposer to access the editor context.
 *
 * @module components/entries/fields/special/RichTextToolbar
 * @since 1.0.0
 */

import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@nextlyhq/ui";
import { UNDO_COMMAND, REDO_COMMAND } from "lexical";
import { useRef, type JSX } from "react";

import {
  ALargeSmall,
  Baseline,
  Bold,
  Image,
  Italic,
  Paintbrush,
  Redo,
  RemoveFormatting,
  Type,
  Underline,
  Undo,
} from "@admin/components/icons";
import { cn } from "@admin/lib/utils";

import { AlignmentDropdown } from "./AlignmentDropdown";
import { BlockTypeDropdown } from "./BlockTypeDropdown";
import { ColourSwatch } from "./ColourSwatch";
import { FormattingDropdown } from "./FormattingDropdown";
import { InsertDropdown } from "./InsertDropdown";
import { SelectionToolbar } from "./SelectionToolbar";
import { ToolbarButton } from "./ToolbarButton";
import { useCaretClearOfToolbar } from "./useCaretClearOfToolbar";
import { useToolbarState } from "./useToolbarState";

// ============================================================
// Constants
// ============================================================

const FONT_FAMILY_OPTIONS = [
  { label: "Default", value: "" },
  { label: "Arial", value: "Arial" },
  { label: "Courier New", value: "Courier New" },
  { label: "Georgia", value: "Georgia" },
  { label: "Times New Roman", value: "Times New Roman" },
  { label: "Trebuchet MS", value: "Trebuchet MS" },
  { label: "Verdana", value: "Verdana" },
];

const FONT_SIZE_OPTIONS = [
  "10px",
  "11px",
  "12px",
  "13px",
  "14px",
  "15px",
  "16px",
  "17px",
  "18px",
  "20px",
  "24px",
  "30px",
  "36px",
  "48px",
  "60px",
  "72px",
];

// ============================================================
// Types
// ============================================================

export interface RichTextToolbarProps {
  /**
   * List of features to enable in the toolbar.
   * If empty or undefined, all features are enabled.
   */
  features?: string[];

  /**
   * Whether the toolbar is disabled.
   */
  disabled?: boolean;

  /**
   * The element the editable surface sits in: the toolbar beside selected text is placed
   * against it. None draws no such toolbar.
   */
  selectionAnchor?: HTMLElement | null;
}

// ============================================================
// Main Component
// ============================================================

export function RichTextToolbar({
  features = [],
  disabled = false,
  selectionAnchor = null,
}: RichTextToolbarProps): JSX.Element {
  const [editor] = useLexicalComposerContext();
  const {
    isBold,
    isItalic,
    isUnderline,
    isStrikethrough,
    isCode,
    isHighlight,
    isLink,
    blockType,
    elementFormat,
    fontFamily,
    fontSize,
    fontColor,
    bgColor,
    canUndo,
    canRedo,
    hasFeature,
    formatText,
    formatHeading,
    formatCodeBlock,
    formatList,
    formatQuote,
    formatParagraph,
    formatAlignment,
    insertHorizontalRule,
    toggleLink,
    insertImage,
    insertVideo,
    insertButtonLink,
    insertTable,
    insertCollapsible,
    insertButtonGroup,
    insertGallery,
    applyFontFamily,
    applyFontSize,
    applyFontColor,
    applyBgColor,
    clearFormatting,
    hasBlockType,
    hasFontSelects,
    hasTextFormatting,
    hasMoreFormatting,
    hasAlignment,
    hasMedia,
  } = useToolbarState(editor, features);
  // The toolbar stays at the top of the scrolling area, so the caret is kept below it.
  const toolbarRef = useRef<HTMLDivElement>(null);
  useCaretClearOfToolbar(editor, toolbarRef);

  return (
    <div
      // Stays at the top of the scrolling area while a long text scrolls under it: below the
      // document editor's own sticky bar, whose height it publishes, and at the very top where
      // there is none. Opaque and above the text, so the words pass behind it.
      className={cn(
        "sticky top-[var(--document-bar-height,0px)] z-20 rounded-t-md bg-background",
        "flex items-center gap-0.5 p-1  border-b border-border flex-wrap",
        disabled && "opacity-50 pointer-events-none"
      )}
      ref={toolbarRef}
      role="toolbar"
      aria-label="Text formatting"
    >
      {/* Undo / Redo */}
      <ToolbarButton
        onClick={() => editor.dispatchCommand(UNDO_COMMAND, undefined)}
        disabled={disabled || !canUndo}
        tooltip="Undo"
        shortcut="Ctrl+Z"
      >
        <Undo className="h-4 w-4" />
      </ToolbarButton>
      <ToolbarButton
        onClick={() => editor.dispatchCommand(REDO_COMMAND, undefined)}
        disabled={disabled || !canRedo}
        tooltip="Redo"
        shortcut="Ctrl+Y"
      >
        <Redo className="h-4 w-4" />
      </ToolbarButton>

      {/* Block Type Dropdown */}
      {hasBlockType && (
        <>
          <Separator orientation="vertical" className="h-6 mx-1" />
          <BlockTypeDropdown
            blockType={blockType}
            disabled={disabled}
            hasFeature={hasFeature}
            formatHeading={formatHeading}
            formatList={formatList}
            formatQuote={formatQuote}
            formatCodeBlock={formatCodeBlock}
            formatParagraph={formatParagraph}
          />
        </>
      )}

      {/* Font Family / Size */}
      {hasFontSelects && (
        <>
          <Separator orientation="vertical" className="h-6 mx-1" />

          {hasFeature("fontFamily") && (
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="flex items-center">
                  <Select
                    value={fontFamily}
                    onValueChange={val =>
                      applyFontFamily(val === "__default__" ? "" : val)
                    }
                  >
                    <SelectTrigger
                      size="default"
                      className="h-8 w-[130px] text-xs gap-1"
                      // Named for what it chooses: the value it shows, or
                      // its placeholder, says nothing of that to a screen
                      // reader, and the tooltip names nothing until it opens.
                      aria-label="Font family"
                    >
                      <Type className="h-3.5 w-3.5 shrink-0" />
                      <SelectValue placeholder="Font" />
                    </SelectTrigger>
                    <SelectContent>
                      {FONT_FAMILY_OPTIONS.map(opt => (
                        <SelectItem
                          key={opt.value || "__default__"}
                          value={opt.value || "__default__"}
                        >
                          <span
                            style={
                              opt.value ? { fontFamily: opt.value } : undefined
                            }
                          >
                            {opt.label}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </TooltipTrigger>
              <TooltipContent side="bottom">Font Family</TooltipContent>
            </Tooltip>
          )}

          {hasFeature("fontSize") && (
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="flex items-center">
                  <Select value={fontSize} onValueChange={applyFontSize}>
                    <SelectTrigger
                      size="default"
                      className="h-8 w-[80px] text-xs gap-1"
                      // Named as the font choice beside it is.
                      aria-label="Font size"
                    >
                      <ALargeSmall className="h-3.5 w-3.5 shrink-0" />
                      <SelectValue placeholder="Size" />
                    </SelectTrigger>
                    <SelectContent>
                      {FONT_SIZE_OPTIONS.map(size => (
                        <SelectItem key={size} value={size}>
                          {size}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </TooltipTrigger>
              <TooltipContent side="bottom">Font Size</TooltipContent>
            </Tooltip>
          )}
        </>
      )}

      {/* B / I / U + Color Pickers */}
      {hasTextFormatting && (
        <>
          <Separator orientation="vertical" className="h-6 mx-1" />

          {hasFeature("bold") && (
            <ToolbarButton
              onClick={() => formatText("bold")}
              isActive={isBold}
              disabled={disabled}
              tooltip="Bold"
              shortcut="Ctrl+B"
            >
              <Bold className="h-4 w-4" />
            </ToolbarButton>
          )}
          {hasFeature("italic") && (
            <ToolbarButton
              onClick={() => formatText("italic")}
              isActive={isItalic}
              disabled={disabled}
              tooltip="Italic"
              shortcut="Ctrl+I"
            >
              <Italic className="h-4 w-4" />
            </ToolbarButton>
          )}
          {hasFeature("underline") && (
            <ToolbarButton
              onClick={() => formatText("underline")}
              isActive={isUnderline}
              disabled={disabled}
              tooltip="Underline"
              shortcut="Ctrl+U"
            >
              <Underline className="h-4 w-4" />
            </ToolbarButton>
          )}

          {hasFeature("fontColor") && (
            <ColourSwatch
              label="Text Color"
              icon={<Baseline className="h-4 w-4" />}
              value={fontColor}
              onChange={applyFontColor}
              disabled={disabled}
              swatchClassName=""
            />
          )}

          {hasFeature("bgColor") && (
            <ColourSwatch
              label="Background Color"
              icon={<Paintbrush className="h-4 w-4" />}
              value={bgColor}
              onChange={applyBgColor}
              disabled={disabled}
              swatchClassName="border border-border"
            />
          )}
        </>
      )}

      {/* More Formatting Dropdown */}
      {hasMoreFormatting && (
        <>
          <Separator orientation="vertical" className="h-6 mx-1" />
          <FormattingDropdown
            disabled={disabled}
            hasFeature={hasFeature}
            isStrikethrough={isStrikethrough}
            isCode={isCode}
            isHighlight={isHighlight}
            formatText={formatText}
            insertHorizontalRule={insertHorizontalRule}
          />
        </>
      )}

      {/* Alignment Dropdown */}
      {hasAlignment && (
        <>
          <Separator orientation="vertical" className="h-6 mx-1" />
          <AlignmentDropdown
            elementFormat={elementFormat}
            disabled={disabled}
            formatAlignment={formatAlignment}
          />
        </>
      )}

      {/* The Add menu, with Add image beside it as a button of its own: the commonest
          thing added, one press away rather than inside the menu (which still lists it).
          Called Add, as the menu is: the editor's one word for putting something in. */}
      {hasMedia && (
        <>
          <Separator orientation="vertical" className="h-6 mx-1" />
          {hasFeature("upload") && (
            <ToolbarButton
              onClick={insertImage}
              disabled={disabled}
              tooltip="Add image"
            >
              <Image className="h-4 w-4" />
            </ToolbarButton>
          )}
          <InsertDropdown
            disabled={disabled}
            isLink={isLink}
            hasFeature={hasFeature}
            toggleLink={toggleLink}
            insertImage={insertImage}
            insertVideo={insertVideo}
            insertButtonLink={insertButtonLink}
            insertButtonGroup={insertButtonGroup}
            insertTable={insertTable}
            insertCollapsible={insertCollapsible}
            insertGallery={insertGallery}
          />
        </>
      )}

      {/* Clear formatting - always available */}
      <Separator orientation="vertical" className="h-6 mx-1" />
      <ToolbarButton
        onClick={clearFormatting}
        disabled={disabled}
        tooltip="Clear Formatting"
      >
        <RemoveFormatting className="h-4 w-4" />
      </ToolbarButton>

      {/* Beside selected text, from the same state as this toolbar. */}
      {disabled ? null : (
        <SelectionToolbar
          editor={editor}
          anchor={selectionAnchor}
          ceilingRef={toolbarRef}
          hasFeature={hasFeature}
          formatText={formatText}
          toggleLink={toggleLink}
          isBold={isBold}
          isItalic={isItalic}
          isUnderline={isUnderline}
          isStrikethrough={isStrikethrough}
          isCode={isCode}
          isLink={isLink}
        />
      )}
    </div>
  );
}

// ============================================================
// Exports
// ============================================================
