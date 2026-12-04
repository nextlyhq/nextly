"use client";

/**
 * The variant a selected placement uses, and the control that changes it.
 *
 * Draws what `component-variants` decides. A placement's own values are kept
 * whatever variant it picks: they are written over the variant's, so changing
 * the variant changes only the fields the placement has not set itself.
 *
 * A placement holding the key of a variant the component no longer has says
 * so, "Variant removed, showing defaults", with Clear, rather than showing an
 * empty choice: the key is kept so a restored version brings the variant back,
 * and the author decides whether to let it go.
 *
 * @module variant-picker
 */
import {
  findNode,
  readableDefinition,
  type ComponentDocument,
  type ComponentLookup,
} from "@nextlyhq/blocks-engine";
import {
  Button,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import { CircleAlert } from "lucide-react";
import * as React from "react";

import type { EditorState } from "../store/editor-state";
import { STYLE_PROPERTY_WORDS } from "../glossary/words";
import {
  chooseVariantOp,
  variantChoiceOf,
  type VariantChoice,
} from "../panels/components/component-variants";

/**
 * What the picker's control spells "no variant". Every variant's own value is
 * prefixed, so no stored key can collide with it.
 */
const NONE = "none";

function encodeVariant(id: string): string {
  return `=${id}`;
}

/**
 * The picker for one placement. When its component offers no variants and
 * it holds none: "No variants yet · Add one in the component" for someone
 * who may edit the component, and nothing for anyone else, who could not
 * act on it.
 *
 * @experimental Settles when the component editor ships.
 */
export function VariantPicker({
  editor,
  nodeId,
  definition,
  disabled,
  mayEditComponent,
}: {
  editor: EditorState;
  nodeId: string;
  definition: ComponentDocument | undefined;
  /** True while the placement is locked, so it cannot change. */
  disabled?: boolean;
  /** Whether the person may edit the component, where variants are added. */
  mayEditComponent?: boolean;
}): React.JSX.Element | null {
  const node = findNode(editor.document.nodes, nodeId);
  const id = React.useId();
  // A definition that could not be loaded says so below; reading its
  // absence as "this variant was removed" would say something untrue.
  if (node === undefined || definition === undefined) return null;
  const choice = variantChoiceOf(definition, node);
  if (choice.options.length === 0 && choice.chosen === undefined) {
    return mayEditComponent === true ? <NoVariantsYet /> : null;
  }

  // Read the node again at commit: a choice made after another edit replaced
  // the node must not write back the older props.
  const choose = (variantId: string | undefined) => {
    const now = findNode(editor.document.nodes, nodeId);
    if (now !== undefined) editor.apply(chooseVariantOp(now, variantId));
  };

  return (
    // A row like the fields below it, its label beside the menu, inside the
    // fields' container so it stacks with them when the rail is narrow.
    <section
      className="nx-inspector__fields nx-variant-picker"
      data-variant-picker=""
    >
      <div className="nx-inspector__field">
        <Label htmlFor={id}>Variant</Label>
        {choice.removed ? (
          <RemovedVariant
            onClear={() => choose(undefined)}
            disabled={disabled}
          />
        ) : (
          <Select
            value={
              choice.chosen === undefined ? NONE : encodeVariant(choice.chosen)
            }
            disabled={disabled}
            onValueChange={next =>
              choose(next === NONE ? undefined : next.slice(1))
            }
          >
            <SelectTrigger id={id} size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>Default</SelectItem>
              {choice.options.map(option => (
                <SelectItem key={option.id} value={encodeVariant(option.id)}>
                  {optionLabel(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
    </section>
  );
}

/** The Variant row of a component with none, for someone who may add one. */
function NoVariantsYet(): React.JSX.Element {
  return (
    <section
      className="nx-inspector__fields nx-variant-picker"
      data-variant-picker=""
    >
      <div className="nx-inspector__field">
        <span className="nx-variant-picker__label">Variant</span>
        <p className="nx-inspector__note nx-variant-picker__none">
          {STYLE_PROPERTY_WORDS.noVariants}
        </p>
      </div>
    </section>
  );
}

/** What the picker calls a variant, marked when it presets nothing. */
function optionLabel(option: VariantChoice["options"][number]): string {
  return option.empty ? `${option.label} (no changes)` : option.label;
}

/** The notice for a placement whose variant was deleted, with Clear. */
function RemovedVariant({
  onClear,
  disabled,
}: {
  onClear: () => void;
  disabled: boolean | undefined;
}): React.JSX.Element {
  return (
    <div className="nx-variant-picker__removed" role="status">
      <CircleAlert size={14} aria-hidden="true" />
      <span>Variant removed, showing defaults</span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={disabled}
        aria-label="Clear the removed variant"
        onClick={onClear}
      >
        Clear
      </Button>
    </div>
  );
}

/**
 * The definition a placement resolves against, from the lookup the canvas
 * composes with.
 *
 * @experimental Settles when the component editor ships.
 */
export function placedDefinition(
  definitions: ComponentLookup,
  componentId: string | undefined
): ComponentDocument | undefined {
  // Under the resolver's own rule for a supplied definition, so the picker
  // offers the variants of exactly the definition the canvas draws.
  if (componentId === undefined) return undefined;
  return readableDefinition(definitions.get(componentId));
}
