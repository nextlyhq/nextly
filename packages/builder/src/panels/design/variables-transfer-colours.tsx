/**
 * The import preview's new variables and its one question about colors: each
 * color group the file adds, drawn as a card with its colors' strip and
 * marked "New group" where the site has no such group; the file's other new
 * variables under the panel's own headings; and "Put colors without a group
 * in:", which asks where the colors the file holds in no group go, offering
 * the site's groups, the file's and "New group…".
 *
 * Also the message an import leaves in the panel: what it skipped, each value
 * with what would work, kept until the author dismisses it or starts the
 * next import.
 *
 * @module variables-transfer-colours
 */
import {
  MAX_TOKEN_LABEL_LENGTH,
  type SiteToken,
  tokenDisplayLabel,
  tokenLabelIssue,
} from "@nextlyhq/blocks-engine";
import {
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  TooltipProvider,
} from "@nextlyhq/ui";
import { X } from "lucide-react";
import * as React from "react";

import { IMPORT_COLOR_WORDS as WORDS } from "../../glossary/editor-words";
import { ChromeTooltip } from "../../shared/chrome-tooltip";

import { variableGroups } from "./tokens-studio";
import { colorsWithoutAGroup, type ImportPlan } from "./tokens-transfer";

type ReadyPlan = Extract<ImportPlan, { ok: true }>;

/** The menu's value for "New group…"; a group's is its place in the menu. */
const NEW_GROUP = "new";

/** Where the colors without a group go, as the author has answered. */
export interface ColourChoice {
  /** The colors the file adds in no group; the question is asked for these. */
  readonly ungrouped: readonly SiteToken[];
  /** The groups offered: the site's, then those the file adds. */
  readonly options: readonly string[];
  /** The option chosen, by its place, or "New group…". */
  readonly picked: string;
  readonly pick: (picked: string) => void;
  /** A new group's name, as typed. */
  readonly typed: string;
  readonly type: (name: string) => void;
  /** The group they go in, once there is one to name. */
  readonly into: string | undefined;
  /** Whether the import can go ahead: a new group has its name. */
  readonly ready: boolean;
}

/**
 * The colors a file adds, by the group the file puts them in, in the order
 * they come: colors with no group are left out, since they are asked about.
 */
function groupedColours(plan: ReadyPlan): Map<string, SiteToken[]> {
  const byGroup = new Map<string, SiteToken[]>();
  for (const token of plan.added) {
    if (token.kind !== "color" || token.group === undefined) continue;
    const held = byGroup.get(token.group);
    if (held === undefined) byGroup.set(token.group, [token]);
    else held.push(token);
  }
  return byGroup;
}

/**
 * The question's state. It starts on `last`, the group the author last
 * opened, while the site has it; else on the site's last group, which is
 * where a color with no group always landed, so leaving it changes nothing;
 * with no group on the site, on the file's first, else on "New group…".
 */
export function useImportColours(
  plan: ReadyPlan,
  groups: readonly string[],
  last?: string
): ColourChoice {
  const asked = React.useMemo(() => colorsWithoutAGroup(plan), [plan]);
  const options = React.useMemo(
    () => [
      ...groups,
      ...[...groupedColours(plan).keys()].filter(
        group => !groups.includes(group)
      ),
    ],
    [plan, groups]
  );
  // With no group anywhere to offer, the colors land as they always have,
  // in the panel's one list, and nothing is asked.
  const ungrouped = options.length === 0 ? [] : asked;
  const [picked, pick] = React.useState(() =>
    startingOption(groups, options, last)
  );
  const [typed, type] = React.useState("");
  const named = typed.trim();
  // A new group's name is taken only as one the site can store.
  const storable = named !== "" && tokenLabelIssue(named) === undefined;
  const into =
    ungrouped.length === 0
      ? undefined
      : picked === NEW_GROUP
        ? storable
          ? named
          : undefined
        : options[Number(picked)];
  return {
    ungrouped,
    options,
    picked,
    pick,
    typed,
    type,
    into,
    ready: ungrouped.length === 0 || into !== undefined,
  };
}

/**
 * Where the question starts, by the option's place: the group last opened
 * while the site has it, else the site's last group, else the file's first,
 * else "New group…".
 */
function startingOption(
  groups: readonly string[],
  options: readonly string[],
  last: string | undefined
): string {
  const opened = last === undefined ? -1 : groups.indexOf(last);
  if (opened !== -1) return String(opened);
  if (groups.length > 0) return String(groups.length - 1);
  return options.length > 0 ? "0" : NEW_GROUP;
}

/** The new variables, then the question about colors without a group. */
export function ImportColours({
  plan,
  groups,
  choice,
}: {
  plan: ReadyPlan;
  groups: readonly string[];
  choice: ColourChoice;
}): React.JSX.Element {
  const byGroup = groupedColours(plan);
  // Every other new variable under the panel's own headings, the colors the
  // question doesn't ask about among them, so each is named before import.
  const asked = new Set(choice.ungrouped);
  const others = variableGroups({
    tokens: plan.added.filter(
      token =>
        !asked.has(token) &&
        (token.kind !== "color" || token.group === undefined)
    ),
  }).filter(group => group.entries.length > 0);
  return (
    <>
      {byGroup.size + others.length === 0 ? null : (
        <section className="nx-vars-import__section">
          <h3>New</h3>
          <ul className="nx-vars-import__groups">
            {[...byGroup].map(([group, colours]) => (
              <GroupCard
                key={`colors-${group}`}
                title={group}
                names={colours.map(tokenDisplayLabel)}
                swatches={colours.map(token => token.values.light)}
                isNew={!groups.includes(group)}
              />
            ))}
            {others.map(group => (
              <GroupCard
                key={group.group}
                title={group.heading}
                names={group.entries.map(entry => entry.label)}
              />
            ))}
          </ul>
        </section>
      )}
      {choice.ungrouped.length === 0 ? null : (
        <UngroupedQuestion choice={choice} />
      )}
    </>
  );
}

/** One group of new variables: its name, how many, and their names. */
export function GroupCard({
  title,
  names,
  swatches,
  isNew = false,
}: {
  title: string;
  names: readonly string[];
  /** A color group's colors, drawn as a strip. */
  swatches?: readonly string[];
  /** A color group the site doesn't have yet. */
  isNew?: boolean;
}): React.JSX.Element {
  const id = React.useId();
  return (
    <li className="nx-vars-import__group" aria-labelledby={id}>
      <div className="nx-vars-import__group-head">
        {swatches === undefined ? null : (
          <span className="nx-vars-import__strip" aria-hidden="true">
            {swatches.map((colour, at) => (
              <i
                key={`${String(at)}-${colour}`}
                style={{ background: colour }}
              />
            ))}
          </span>
        )}
        <span id={id} className="nx-vars-import__group-name">
          {title}
        </span>
        <span className="nx-vars-import__count">{names.length}</span>
        {isNew ? (
          <span className="nx-vars-import__badge">{WORDS.newGroup}</span>
        ) : null}
      </div>
      <p className="nx-vars-import__names">{names.join(", ")}</p>
    </li>
  );
}

/** "Put colors without a group in:", with the colors it is asked for. */
function UngroupedQuestion({
  choice,
}: {
  choice: ColourChoice;
}): React.JSX.Element {
  const id = React.useId();
  const shown =
    choice.picked === NEW_GROUP
      ? WORDS.newGroupOption
      : (choice.options[Number(choice.picked)] ?? "");
  return (
    <section
      className="nx-vars-import__section"
      aria-label={WORDS.withoutGroup}
    >
      <h3>
        {WORDS.withoutGroup}{" "}
        <span className="nx-vars-import__count">{choice.ungrouped.length}</span>
      </h3>
      <div className="nx-vars-import__ask">
        <p className="nx-vars-import__names">
          {choice.ungrouped.map(tokenDisplayLabel).join(", ")}
        </p>
        <label htmlFor={id} className="nx-vars-import__ask-label">
          {WORDS.putInto}
        </label>
        <Select value={choice.picked} onValueChange={choice.pick}>
          <SelectTrigger id={id} className="nx-vars-import__select">
            <SelectValue>{shown}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {choice.options.map((group, at) => (
              <SelectItem key={`${String(at)}-${group}`} value={String(at)}>
                {group}
              </SelectItem>
            ))}
            <SelectItem value={NEW_GROUP}>{WORDS.newGroupOption}</SelectItem>
          </SelectContent>
        </Select>
        {choice.picked === NEW_GROUP ? (
          <Input
            aria-label={WORDS.groupName}
            maxLength={MAX_TOKEN_LABEL_LENGTH}
            placeholder={WORDS.groupName}
            value={choice.typed}
            onChange={event => choice.type(event.target.value)}
          />
        ) : null}
      </div>
    </section>
  );
}

/**
 * What an import said, at the top of the Design panel: the headline, each
 * value it skipped with what would work, and Dismiss. It stays until the
 * author dismisses it or starts the next import, since it is the only list
 * of what did not arrive. It is drawn inside a live region that is always
 * there, since one drawn with its words already in it may go unannounced.
 */
export function ImportNotice({
  notice,
  onDismiss,
}: {
  notice: { readonly head: string; readonly lines: readonly string[] } | null;
  onDismiss: () => void;
}): React.JSX.Element {
  const id = React.useId();
  // The live region stays mounted, empty and out of the layout, so the
  // message is announced when it arrives.
  return (
    <div className="nx-vars-notice-live" role="status">
      {notice === null ? null : (
        <NoticeBox
          id={id}
          head={notice.head}
          lines={notice.lines}
          onDismiss={onDismiss}
        />
      )}
    </div>
  );
}

function NoticeBox({
  id,
  head,
  lines,
  onDismiss,
}: {
  id: string;
  head: string;
  lines: readonly string[];
  onDismiss: () => void;
}): React.JSX.Element {
  return (
    <div
      className="nx-vars__notice nx-vars-notice"
      role="group"
      aria-labelledby={id}
    >
      <div className="nx-vars-notice__text">
        <p id={id} className="nx-vars-notice__head">
          {head}
        </p>
        {lines.length === 0 ? null : (
          <ul className="nx-vars-notice__lines">
            {lines.map((line, at) => (
              <li key={`${String(at)}-${line}`}>{line}</li>
            ))}
          </ul>
        )}
      </div>
      <TooltipProvider delayDuration={300}>
        {/* The tooltip is the button's only visible name, as on every icon
            button beside the canvas. */}
        <ChromeTooltip content={WORDS.dismiss}>
          <button
            type="button"
            className="nx-vars__icon-button nx-vars-notice__dismiss"
            aria-label={WORDS.dismiss}
            onClick={onDismiss}
          >
            <X aria-hidden="true" size={14} />
          </button>
        </ChromeTooltip>
      </TooltipProvider>
    </div>
  );
}
