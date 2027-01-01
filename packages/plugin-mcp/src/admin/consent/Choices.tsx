/**
 * What a person chooses for an app: the level, and which collections and
 * Singles it may see.
 *
 * @module admin/consent/Choices
 */
import { Button, Checkbox } from "@nextlyhq/plugin-sdk/admin";
import { useId, useState, type JSX } from "react";

import type { AccessLevel } from "../../oauth/sign-in/ceiling";
import type { AskAnswer } from "../../oauth/sign-in/consent-request";
import { levelWords, withheldWords } from "../level-words";

import { Icon } from "./icons";
import { QUIET } from "./parts";
import * as words from "./words";

const LABEL =
  "text-[13px] leading-[19px] font-semibold [overflow-wrap:anywhere] text-foreground";

/** One level's name and what it lets an app do. */
function LevelWords({
  level,
  tools,
}: {
  level: AccessLevel;
  tools: AskAnswer["tools"];
}): JSX.Element {
  const { name, does } = levelWords(level, tools);
  return (
    <span className="grid min-w-0 gap-0.5">
      <span className="text-sm leading-5 font-medium text-foreground">
        {name}
      </span>
      <span className={QUIET}>{does}</span>
    </span>
  );
}

/** The levels on offer; one alone is said rather than chosen. */
export function Levels({
  answer,
  level,
  onLevel,
}: {
  answer: AskAnswer;
  level: AccessLevel;
  onLevel: (level: AccessLevel) => void;
}): JSX.Element {
  const label = useId();
  const { app, levels, asked, aboveAsked, draftsWithheld, tools } = answer;
  const card = "flex gap-2.5 rounded-lg border p-3";
  if (levels.length < 2) {
    return (
      <div role="group" aria-labelledby={label} className="grid gap-2">
        <p id={label} className={LABEL}>
          {words.mayDo(app.name)}
        </p>
        <div className={`${card} border-border`}>
          <Icon name="check" className="mt-0.5 size-4 text-foreground" />
          <LevelWords level="read" tools={tools} />
        </div>
        {asked.level === "draft" && draftsWithheld !== null ? (
          <p className={`${QUIET} [overflow-wrap:anywhere]`}>
            {withheldWords(app.name, draftsWithheld, tools)}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <fieldset className="m-0 grid min-w-0 gap-2 border-0 p-0">
      <legend className={`${LABEL} mb-2 p-0`}>{words.mayDo(app.name)}</legend>
      {levels.map(each => (
        <label
          key={each}
          className={`${card} cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring ${
            each === level
              ? "border-foreground ring-1 ring-foreground"
              : "border-border hover:border-muted-foreground"
          }`}
        >
          <input
            type="radio"
            name={label}
            value={each}
            checked={each === level}
            onChange={() => onLevel(each)}
            className="mt-0.5 size-4 shrink-0 accent-foreground outline-none"
          />
          <span className="grid min-w-0 gap-1">
            <LevelWords level={each} tools={tools} />
            {aboveAsked.includes(each) ? (
              <span className="text-[12.5px] leading-[18px] [overflow-wrap:anywhere] text-foreground">
                {words.askedOnlyToRead(app.name)}
              </span>
            ) : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

const GROUPS = [
  ["collection", "Collections"],
  ["single", "Singles"],
] as const;

/** What keeps "Allow" waiting, or null. */
export function contentProblem(
  chosen: ReadonlySet<string>,
  most: number
): string | null {
  if (chosen.size === 0) return words.CHOOSE_ONE;
  return chosen.size > most ? words.chooseFewer(most) : null;
}

/** What the app may see: all the person can read, until they choose fewer. */
export function Content({
  answer,
  chosen,
  onChosen,
  problemId,
}: {
  answer: AskAnswer;
  chosen: ReadonlySet<string>;
  onChosen: (chosen: ReadonlySet<string>) => void;
  /** Names the line that says what keeps "Allow" waiting. */
  problemId: string;
}): JSX.Element {
  const { content, mostContent } = answer;
  const tooMany = content.length > mostContent;
  // Closed, the list says "all"; where that isn't what is chosen, it is open.
  const [open, setOpen] = useState(tooMany || chosen.size < content.length);
  const [changed, setChanged] = useState(false);
  const label = useId();
  const list = useId();
  const problem = contentProblem(chosen, mostContent);
  const toggle = (slug: string) => {
    const next = new Set(chosen);
    if (!next.delete(slug)) next.add(slug);
    setChanged(true);
    onChosen(next);
  };
  return (
    <div role="group" aria-labelledby={label} className="grid gap-2">
      <p id={label} className={LABEL}>
        {words.CAN_SEE}
      </p>
      {tooMany ? (
        <p className={QUIET}>
          {words.tooManyForOne(content.length, mostContent)}
        </p>
      ) : null}
      <div className="grid gap-3 rounded-lg border border-border p-3">
        <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
          <span aria-live="polite" className="text-[13px] leading-[19px]">
            {words.chosenOf(chosen.size, content.length)}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={open}
            aria-controls={open ? list : undefined}
            onClick={() => setOpen(was => !was)}
          >
            {open ? "Done" : "Choose"}
            <Icon
              name="open"
              className={`size-3.5 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
            />
          </Button>
        </div>
        {open ? (
          <div id={list} className="grid gap-3">
            {GROUPS.map(([kind, title]) => {
              const items = content.filter(item => item.kind === kind);
              return items.length === 0 ? null : (
                <fieldset key={kind} className="m-0 min-w-0 border-0 p-0">
                  <legend className={`${QUIET} mb-1 p-0`}>{title}</legend>
                  <div className="grid max-h-[260px] gap-0.5 overflow-auto">
                    {items.map(item => (
                      <label
                        key={item.slug}
                        className="flex min-h-7 cursor-pointer items-center gap-2.5 rounded-md px-1.5 text-[13px] leading-[19px] focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-ring"
                      >
                        <Checkbox
                          checked={chosen.has(item.slug)}
                          onCheckedChange={() => toggle(item.slug)}
                        />
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          {item.label}
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              );
            })}
          </div>
        ) : null}
        {problem === null ? null : (
          <p
            id={problemId}
            // Said aloud once the person has changed something; before that it
            // stands there as the rest of the page does.
            role={changed ? "alert" : undefined}
            className="text-[13px] font-medium"
          >
            {problem}
          </p>
        )}
      </div>
      <p className={QUIET}>{words.LATER_NOT_INCLUDED}</p>
    </div>
  );
}
