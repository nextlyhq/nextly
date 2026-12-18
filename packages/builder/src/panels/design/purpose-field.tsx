/**
 * What a spacing value is for: padding, margin, gap, or any of them. Each
 * spacing list offers the values for its kind, so this choice, made where the
 * value is made and edited, is what puts it in one list or in all three.
 *
 * @module purpose-field
 */
import { tokenIdentity, type SiteTokenSet } from "@nextlyhq/blocks-engine";
import * as React from "react";

import { PURPOSE_WORDS } from "../../glossary/editor-words";
import { SegmentChoices } from "../../inspector/segment-choices";
import { spacingUseOf, type SpacingUse } from "../../styles/style-variables";

import { labelNewVariable, lengthFamilyOf } from "./tokens-studio";

/** The choices in the order they are drawn. */
const USES: readonly SpacingUse[] = ["any", "padding", "margin", "gap"];

/** The labelled choice alone, with nothing stored behind it. */
function PurposeField({
  value,
  readOnly,
  onChange,
}: {
  /** What the value is for now: what it says, else what its name says. */
  value: SpacingUse;
  readOnly: boolean;
  onChange: (value: SpacingUse) => void;
}): React.JSX.Element {
  const labelId = React.useId();
  return (
    <div className="nx-vars-editor__field">
      <span className="nx-vars-editor__label" id={labelId}>
        {PURPOSE_WORDS.label}
      </span>
      {/* Only for disabling the choices at once: the radio group inside is
          the one named group. */}
      <fieldset
        // The Fixed / Fluid switch's own fieldset, which draws nothing.
        className="nx-size-modes__switch"
        role="presentation"
        disabled={readOnly}
      >
        <SegmentChoices
          options={USES}
          on={value}
          labels={PURPOSE_WORDS.uses}
          labelId={labelId}
          onChoose={use => {
            // Pressing the one in force says nothing new, so a value read
            // from its name is not stored as if its author had said so.
            if (!readOnly && use !== value) onChange(use);
          }}
        />
      </fieldset>
    </div>
  );
}

/**
 * The choice for one of the site's values, or for one an add form is making,
 * written to it as it is made.
 * Nothing for a value no spacing list offers: a radius, a color, or the
 * Button's own padding, listed with the spacing but read by Buttons alone.
 */
export function PurposeForToken({
  tokens,
  at,
  name,
  isNew,
  readOnly,
  onChange,
}: {
  tokens: SiteTokenSet;
  at: number;
  /** Its name as typed, which a value never saved still takes its code name from. */
  name: string;
  isNew: boolean;
  readOnly: boolean;
  onChange: (tokens: SiteTokenSet) => void;
}): React.JSX.Element | null {
  const named = isNew ? labelNewVariable(tokens, at, name) : tokens;
  const token = named.tokens[at];
  if (token === undefined || lengthFamilyOf(token) !== "spacing") return null;
  return (
    <PurposeField
      value={spacingUseOf({ ...token, identity: tokenIdentity(token) })}
      readOnly={readOnly}
      onChange={purpose =>
        onChange({
          ...tokens,
          tokens: tokens.tokens.map((each, index) =>
            index === at ? { ...each, purpose } : each
          ),
        })
      }
    />
  );
}
