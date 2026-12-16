/**
 * The switch for the rail's single-letter panel keys, one of the person's
 * own editor preferences: the shell draws it, and the host places it in its
 * Settings, where an author looks for a setting, rather than at the foot of
 * Help's list of shortcuts.
 *
 * @module panel-keys-switch
 */
import { Label, Switch, type ActiveShortcut } from "@nextlyhq/ui";
import * as React from "react";

import type { PanelKeysSetting } from "./help-dialog";

/** What the switch is called. */
const PANEL_KEYS_LABEL = "Single-letter shortcuts";

/**
 * What the switch's hint says, in one sentence: the keys this editor offers,
 * by name, and why someone would turn them off.
 */
function panelKeysHint(shortcuts: readonly ActiveShortcut[]): string {
  const letters = new Intl.ListFormat("en", { type: "conjunction" }).format(
    shortcuts.map(shortcut => shortcut.keys.toUpperCase())
  );
  const what =
    letters === "" ? "Single letters open panels" : `${letters} open panels`;
  return `${what}; turn them off if you use speech input or press them by accident.`;
}

/**
 * The switch for the panel keys: a key with no modifier can be set off by
 * speech input or a stray press, so an author can turn them off (WCAG
 * 2.1.4). It applies at once, for this person in this browser.
 */
export function PanelKeysSwitch({
  setting,
}: {
  setting: Pick<PanelKeysSetting, "on" | "onChange" | "shortcuts">;
}): React.JSX.Element {
  const id = React.useId();
  const hintId = React.useId();
  return (
    <div
      className="flex items-start justify-between gap-4 text-sm"
      data-panel-keys-switch=""
    >
      <div className="space-y-0.5">
        <Label htmlFor={id}>{PANEL_KEYS_LABEL}</Label>
        <p id={hintId} className="text-xs text-muted-foreground">
          {panelKeysHint(setting.shortcuts)}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={hintId}
        checked={setting.on}
        onCheckedChange={setting.onChange}
      />
    </div>
  );
}
