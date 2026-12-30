/**
 * How the Visitor words screen names each word: grouped by where visitors
 * meet it, each with a label saying where it shows and a line saying when.
 * Every word the plugin ships has a row here, and a unit test holds the two
 * together, so a word added to the plugin cannot go missing from the screen.
 *
 * @module admin/components/visitor-words/word-rows
 */
import type { VisitorWords } from "../../../utils/visitor-words";

/** One word's row. */
export interface WordRow {
  readonly key: keyof VisitorWords;
  /** Where the word shows: the box's label. */
  readonly label: string;
  /** When visitors meet it, and the placeholders it may use. */
  readonly description: string;
}

/** A heading of rows. */
export interface WordGroup {
  readonly title: string;
  readonly rows: readonly WordRow[];
}

/** The placeholders a rule of two numbers uses. */
const RANGE = "Use {min} and {max} for the numbers.";
/** The placeholder a rule of the fewest picks uses. */
const MIN = "Use {min} for the number.";
/** The placeholder a rule of the most picks uses. */
const MAX = "Use {max} for the number.";

/** Every word, in the order the screen lists them. */
export const WORD_GROUPS: readonly WordGroup[] = [
  {
    title: "Buttons and marks",
    rows: [
      {
        key: "submit",
        label: "Send button",
        description: "On a form whose author didn't name its button.",
      },
      {
        key: "choose",
        label: "Dropdown's empty choice",
        description: "First in a dropdown, before anything is chosen.",
      },
      {
        key: "requiredNote",
        label: "Required note",
        description:
          "Above a form with required fields, after the * that marks them.",
      },
      {
        key: "required",
        label: "Required, read aloud",
        description: "Read by screen readers after a required field's label.",
      },
    ],
  },
  {
    title: "Other choice",
    rows: [
      {
        key: "other",
        label: "Other choice",
        description:
          "The extra choice a field offers, where its author named none.",
      },
      {
        key: "otherPlaceholder",
        label: "Other box",
        description: "Inside the box that opens when Other is picked.",
      },
      {
        key: "otherEmpty",
        label: "Other left empty",
        description: "When Other is picked and its box is left empty.",
      },
    ],
  },
  {
    title: "After sending",
    rows: [
      {
        key: "sent",
        label: "Sent",
        description: "After a form is sent, where its author wrote no message.",
      },
      {
        key: "invalid",
        label: "Answers not accepted",
        description: "Above the form when some answers weren't accepted.",
      },
      {
        key: "closed",
        label: "Form closed",
        description: "In place of a form that isn't taking answers.",
      },
      {
        key: "error",
        label: "Couldn't send",
        description: "When a form couldn't be sent for any other reason.",
      },
      {
        key: "botCheckFailed",
        label: "Spam check couldn't finish",
        description:
          "Beside a form whose spam check couldn't finish, so nothing was sent.",
      },
      {
        key: "botCheckRetry",
        label: "Run the spam check again",
        description: "The button beside that message.",
      },
    ],
  },
  {
    title: "When an answer is refused",
    rows: [
      {
        key: "refused",
        label: "Answer refused",
        description: "Beside a refused answer that has no reason of its own.",
      },
      {
        key: "atLeastOne",
        label: "Nothing ticked",
        description: "When a required set of checkboxes has none ticked.",
      },
      {
        key: "picksRange",
        label: "Picks outside a range",
        description: `When fewer or more choices are picked than a field allows. ${RANGE}`,
      },
      {
        key: "picksAtLeast",
        label: "Too few picks",
        description: `When fewer choices are picked than a field needs. ${MIN}`,
      },
      {
        key: "picksAtMost",
        label: "Too many picks",
        description: `When more choices are picked than a field allows. ${MAX}`,
      },
      {
        key: "picksExactly",
        label: "Not the exact number of picks",
        description: `When a field needs an exact number of choices. ${MIN}`,
      },
      {
        key: "fileTooLarge",
        label: "File too large",
        description:
          "When a file is larger than its field takes. Use {size} for the limit.",
      },
    ],
  },
  {
    title: "Hints under a field's label",
    rows: [
      {
        key: "hintRange",
        label: "Hint for a range",
        description: `Says how many choices to pick, between two numbers. ${RANGE}`,
      },
      {
        key: "hintAtLeast",
        label: "Hint for at least",
        description: `Says the fewest choices to pick. ${MIN}`,
      },
      {
        key: "hintAtMost",
        label: "Hint for at most",
        description: `Says the most choices to pick. ${MAX}`,
      },
      {
        key: "hintExactly",
        label: "Hint for an exact number",
        description: `Says how many choices to pick. ${MIN}`,
      },
    ],
  },
];
