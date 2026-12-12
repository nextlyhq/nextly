"use client";

import { useId, type JSX } from "react";

import type { FilterControl } from "./activity-filter-options";
import type { ActivityLogFilters } from "./activity-log-address";
import { FilterSelect } from "./FilterSelect";

export interface AgentsBoxProps {
  /** The agent, whom it worked for and the door. */
  agentControls: FilterControl[];
  /** A running plugin's filters, drawn after the box's own. */
  pluginControls: FilterControl[];
  /** Draw each select's name above it, as the phone's sheet does. */
  showLabels?: boolean;
  onChange: (filters: ActivityLogFilters) => void;
}

/** "AI app and Connection", for the note naming a plugin's filters. */
function joinLabels(labels: readonly string[]): string {
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** The plugin a filter's parameter names: `mcp` in `mcp.app`. */
function pluginOf(parameter: string): string {
  return parameter.slice(0, parameter.indexOf("."));
}

/**
 * The Agents box, shown while Source is Agents: which agent, whom it worked
 * for, and how it came in, then each running plugin's own filters. A plugin
 * adds its filters by declaring them; none show where no plugin does.
 */
export function AgentsBox({
  agentControls,
  pluginControls,
  showLabels = false,
  onChange,
}: AgentsBoxProps): JSX.Element | null {
  const headingId = useId();
  if (agentControls.length === 0) return null;
  const plugins = [...new Set(pluginControls.map(c => pluginOf(c.key)))];
  const pluginNote =
    pluginControls.length > 0
      ? ` ${joinLabels(pluginControls.map(c => c.label))} come from the ${joinLabels(plugins)} plugin${plugins.length > 1 ? "s" : ""}.`
      : "";
  return (
    <div
      role="group"
      aria-labelledby={headingId}
      className="grid gap-2 rounded-lg border border-border bg-card px-3 py-2.5"
    >
      <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-muted-foreground">
        <span id={headingId} className="font-semibold text-foreground">
          Agents
        </span>
        <span>
          Pick one agent, whom it worked for or how it came in.{pluginNote}
        </span>
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))]">
        {[...agentControls, ...pluginControls].map(control => (
          <FilterSelect
            key={control.key}
            label={control.label}
            value={control.value}
            groups={control.groups}
            showLabel={showLabels}
            onValueChange={value => onChange(control.apply(value))}
          />
        ))}
      </div>
    </div>
  );
}
