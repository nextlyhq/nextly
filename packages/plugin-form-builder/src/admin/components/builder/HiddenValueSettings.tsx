"use client";

/**
 * A hidden field's settings in the form builder: where its value comes from
 * and the value itself.
 *
 * - **Fixed value** (the default): the value written here, sent with every
 *   submission.
 * - **Filled from the page**: a parameter of the page's address (a
 *   campaign's `utm_source`), its path, title, whole address, or the page
 *   before it, filled as the form is sent (`config/hidden-prefill`). The
 *   value written here is then the fallback, sent where the page gives
 *   nothing or runs no script.
 *
 * @module admin/components/builder/HiddenValueSettings
 */
import type { FieldSettingsSurfaceControlProps } from "@nextlyhq/plugin-sdk/admin";
import {
  FormLabelWithTooltip,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import { type JSX, useState } from "react";

import {
  HIDDEN_PREFILL_SOURCES,
  isPrefillParam,
} from "../../../config/hidden-prefill";
import type { HiddenFieldPrefill, HiddenFormField } from "../../../types";

import { fromPanelField, withFormOnly } from "./panel-field";

/** Where the value comes from, as the builder offers it. */
type ValueSource = "fixed" | HiddenFieldPrefill["source"];

/** What each source is called, in the order offered. */
const SOURCE_LABELS: Readonly<Record<ValueSource, string>> = {
  fixed: "Fixed value",
  query: "Address parameter",
  path: "Page path",
  title: "Page title",
  url: "Page address",
  referrer: "Previous page",
};

/** What each source fills the field with, said under the choice. */
const SOURCE_HELP: Readonly<Record<ValueSource, string>> = {
  fixed: "Sent with every submission, without the visitor seeing it.",
  query:
    "Filled from the address of the page the form is sent from, such as utm_source in ?utm_source=newsletter.",
  path: "Filled with the path of the page the form is sent from, such as /pricing.",
  title: "Filled with the title of the page the form is sent from.",
  url: "Filled with the whole address of the page the form is sent from.",
  referrer:
    "Filled with the address of the page that sent the visitor here, as the browser gives it. Often just the other site's name.",
};

/** Every source, fixed first. */
const SOURCES: readonly ValueSource[] = ["fixed", ...HIDDEN_PREFILL_SOURCES];

/** The prefill a source chosen in the builder stores; none for a fixed value. */
function prefillFor(
  source: ValueSource,
  param: string
): HiddenFieldPrefill | undefined {
  if (source === "fixed") return undefined;
  return source === "query" ? { source, param } : { source };
}

/** Where a hidden field's value comes from, and the value itself. */
export function HiddenValueSettings(
  props: FieldSettingsSurfaceControlProps
): JSX.Element {
  const { field, readOnly, onChange } = props;
  const form = fromPanelField(field) as HiddenFormField;
  // Read as stored, so a parameter still being typed stays in its box.
  const stored = form.prefill;
  const source: ValueSource = stored?.source ?? "fixed";
  // The last name typed, kept while another source is chosen, so coming
  // back to Address parameter brings it back.
  const [lastParam, setLastParam] = useState(
    stored?.source === "query" ? stored.param : ""
  );
  const param = stored?.source === "query" ? stored.param : lastParam;
  const update = (changes: Partial<HiddenFormField>) =>
    onChange(withFormOnly(field, changes));
  const sourceId = `${field.id}-hidden-source`;
  const paramId = `${field.id}-hidden-param`;
  const valueId = `${field.id}-hidden-value`;
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <FormLabelWithTooltip
          label="Value from"
          htmlFor={sourceId}
          description={SOURCE_HELP[source]}
        />
        <Select
          value={source}
          disabled={readOnly}
          onValueChange={next => {
            const chosen = SOURCES.find(each => each === next);
            if (chosen !== undefined) {
              update({ prefill: prefillFor(chosen, param) });
            }
          }}
        >
          <SelectTrigger
            id={sourceId}
            aria-describedby={`${sourceId}-help`}
            className="w-full bg-transparent border-input dark:bg-muted/50"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SOURCES.map(each => (
              <SelectItem key={each} value={each}>
                {SOURCE_LABELS[each]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p id={`${sourceId}-help`} className="text-xs text-muted-foreground">
          {SOURCE_HELP[source]}
        </p>
      </div>
      {source === "query" ? (
        <div className="space-y-2">
          <FormLabelWithTooltip
            label="Parameter name"
            htmlFor={paramId}
            description="The name before the = in the page's address. Letters, digits and _ - . [ ] only."
          />
          <Input
            id={paramId}
            type="text"
            placeholder="utm_source"
            disabled={readOnly}
            value={param}
            // Said at once rather than when the save is refused.
            aria-invalid={isPrefillParam(param) ? undefined : true}
            onChange={e => {
              setLastParam(e.target.value);
              update({ prefill: { source: "query", param: e.target.value } });
            }}
          />
        </div>
      ) : null}
      <div className="space-y-2">
        <FormLabelWithTooltip
          label={source === "fixed" ? "Value" : "Fallback value"}
          htmlFor={valueId}
          description={
            source === "fixed"
              ? SOURCE_HELP.fixed
              : "Sent where the page gives no value, or doesn't run JavaScript."
          }
        />
        <Input
          id={valueId}
          type="text"
          disabled={readOnly}
          value={typeof form.defaultValue === "string" ? form.defaultValue : ""}
          onChange={e => update({ defaultValue: e.target.value || undefined })}
        />
      </div>
    </div>
  );
}
