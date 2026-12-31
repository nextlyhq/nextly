"use client";

/**
 * A setting's choices as cards, one of them in force, each with what it means.
 *
 * A choice may be saved at once and emailed to every owner, so moving through
 * the cards must not choose them: the arrow keys move focus alone, and Space, a
 * click or a tap chooses. A radio group's arrow keys usually choose as they
 * move, which on the way from the first to the third would save the second.
 *
 * @module components/features/ai-access/SettingChoices
 */
import { RadioGroup, RadioGroupItem } from "@nextlyhq/ui";
import {
  Fragment,
  useId,
  type JSX,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

/** How far each arrow key moves, as a radio group's do. */
const MOVES: Readonly<Record<string, 1 | -1>> = {
  ArrowDown: 1,
  ArrowRight: 1,
  ArrowUp: -1,
  ArrowLeft: -1,
};

/**
 * Moves focus to the next or previous choice, round the ends. Taken in the
 * capture phase and stopped there, so the group's own handling, which would
 * choose the one it moves to, never sees the key.
 */
function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const move = MOVES[event.key];
  if (move === undefined || event.altKey || event.ctrlKey || event.metaKey) {
    return;
  }
  const radios = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'),
  ];
  const at = radios.findIndex(radio => radio === document.activeElement);
  if (at === -1) return;
  event.preventDefault();
  event.stopPropagation();
  radios[(at + move + radios.length) % radios.length]?.focus();
}

/** One choice. */
export interface SettingChoice<Value extends string> {
  value: Value;
  name: string;
  /** What it means, under its name. */
  line: string;
  /** What stands under its card, such as what is chosen within it. */
  after?: ReactNode;
  /** Its radio, for a page that gives focus back to it. */
  radioRef?: Ref<HTMLButtonElement>;
}

export interface SettingChoicesProps<Value extends string> {
  choices: readonly SettingChoice<Value>[];
  /** The one shown as chosen; null where none is known to be in force. */
  value: Value | null;
  /** A change is being saved: the choices keep focus and take none. */
  saving: boolean;
  onChoose: (value: Value) => void;
  /** The id of the group's visible label. */
  labelledBy: string;
  /** The ids of what is said about the group beside its label. */
  describedBy?: readonly (string | undefined)[];
  /** How the keys work, said to a screen reader. */
  keys: string;
}

export function SettingChoices<Value extends string>({
  choices,
  value,
  saving,
  onChoose,
  labelledBy,
  describedBy = [],
  keys,
}: SettingChoicesProps<Value>): JSX.Element {
  const ids = useId();
  const keysId = `${ids}-keys`;
  return (
    <>
      <RadioGroup
        value={value ?? ""}
        onValueChange={chosen => {
          const next = choices.find(each => each.value === chosen);
          if (next !== undefined) onChoose(next.value);
        }}
        onKeyDownCapture={moveFocus}
        aria-labelledby={labelledBy}
        aria-describedby={[...describedBy, keysId].filter(Boolean).join(" ")}
        aria-busy={saving}
      >
        {choices.map(each => (
          <Fragment key={each.value}>
            <label
              htmlFor={`${ids}-${each.value}`}
              className="grid cursor-pointer grid-cols-[1rem_minmax(0,1fr)] items-start gap-x-2.5 gap-y-0.5 rounded-lg border border-border px-3 py-2.5 transition-colors hover:bg-accent/40 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:ring-1 has-[[data-state=checked]]:ring-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
            >
              <RadioGroupItem
                ref={each.radioRef}
                id={`${ids}-${each.value}`}
                value={each.value}
                className="mt-0.5"
                aria-labelledby={`${ids}-${each.value}-name`}
                aria-describedby={`${ids}-${each.value}-line`}
              />
              <span
                id={`${ids}-${each.value}-name`}
                className="text-sm font-medium text-foreground"
              >
                {each.name}
              </span>
              <span
                id={`${ids}-${each.value}-line`}
                className="col-start-2 text-xs leading-relaxed text-muted-foreground"
              >
                {each.line}
              </span>
            </label>
            {each.after}
          </Fragment>
        ))}
      </RadioGroup>
      <p id={keysId} className="sr-only">
        {keys}
      </p>
    </>
  );
}
