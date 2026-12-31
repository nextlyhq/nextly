/**
 * The fields a document's answer doesn't name, and what a save does with them.
 *
 * The form shows such a field by the value it starts a field from, which says
 * nothing about what is stored. Sent, it would replace that: so a field the
 * answer left out keeps its stored value until somebody changes it. It is sent
 * from the moment its value differs from the one it started from, also once it
 * is emptied or switched back again. React Hook Form's own dirty state can't
 * say that: it compares the values, and a field typed into and emptied again
 * reads as untouched.
 *
 * An answer can leave a field out for other reasons, such as a save's answer
 * that names only what it was sent. Nothing hangs on which: a field nobody
 * changed needs no saving.
 *
 * One tracker per form, found by the form's `control`, as `copied-values` is.
 *
 * @module components/features/entries/unanswered-fields
 */
import type { FieldConfig } from "nextly/config";
import { useEffect, useMemo, useRef } from "react";
import type { Resolver, UseFormReturn } from "react-hook-form";

import { answersField, getDefaultValues } from "@admin/lib/form/default-values";
import { addressableFieldsWithin } from "@admin/lib/plugins/document-view-registry";

import { sameFieldValue } from "../versions/same-form-value";

type Values = Record<string, unknown>;
type DocumentForm = UseFormReturn<Values>;

const NO_TYPES: ReadonlyMap<string, string> = new Map();

/**
 * The fields of `document` it doesn't name, each with its type; none for a new
 * document, whose starting values are what it is created with.
 */
function unansweredIn(
  fields: readonly FieldConfig[],
  document: Values | null
): [name: string, type: string][] {
  if (document === null) return [];
  return addressableFieldsWithin(fields).flatMap(({ field }) => {
    const { name, type } = field as { name?: unknown; type: string };
    return typeof name === "string" &&
      name !== "" &&
      !answersField(document, name)
      ? [[name, type] as [string, string]]
      : [];
  });
}

/** The other fields, each as the form shows it; all of them for a new document. */
function knownFrom(
  fields: readonly FieldConfig[],
  document: Values | null
): Values {
  const unnamed = unansweredIn(fields, document).map(([name]) => name);
  return omit(
    getDefaultValues([...fields], document ?? undefined),
    new Set(unnamed)
  );
}

/** What one form's saves and recordings ask. */
export interface UnansweredFields {
  /** `values` without the unanswered fields nobody changed. */
  without: (values: Values) => Values;
  /**
   * {@link without} for a recording of `values`, which can hold more than the
   * form does: what a field's own editor has not handed over yet is recorded.
   */
  recorded: (values: Values) => Values;
  /**
   * {@link without} for the form's rules, which still judge such a field where
   * what it shows is what is stored: an empty required one is still missing.
   */
  judged: (values: Values) => Values;
  /** `values` with each unanswered field they leave out as the form starts it. */
  whole: (values: Values) => Values;
  /** {@link without} for a save beginning now, whatever is changed meanwhile. */
  beginSave: () => (values: Values) => Values;
  /**
   * The form starts from `answer`, what a save that sent `sent` came back with,
   * until the next document is read: a field it leaves out is shown blank from
   * then on, whatever is stored. `sent` is what the request carried, not what
   * the form held: that tells what is stored in such a field now.
   */
  startsFrom: (answer: object, sent: Values) => void;
  /** Whether the form's latest document leaves `name` out. */
  leavesOut: (name: string) => boolean;
  /**
   * Runs the reset that takes in a save's answer. A field somebody changed
   * while the save was on its way still counts as changed after it, also one
   * typed into and emptied again.
   */
  adopting: (reset: () => void) => void;
  /**
   * Runs a reset of the form that keeps unsaved work, and with it what counts
   * as changed; nothing is kept where `keeps` says so. Any other reset starts
   * every field afresh, as unchanged.
   */
  keepingChanges: (reset: () => void, keeps?: boolean) => void;
}

interface Tracker extends UnansweredFields {
  /** The unanswered fields of the document as read, each with its type. */
  read: ReadonlyMap<string, string>;
  fields: readonly FieldConfig[];
  /** The fields it named, as the form shows them. */
  named: Values;
  /** The unanswered fields a required rule can't judge, by their names. */
  notJudged: () => ReadonlySet<string>;
  /** Both those and the ones a save's answer left out since. */
  types: () => ReadonlyMap<string, string>;
  watch: () => () => void;
}

const byControl = new WeakMap<object, Tracker>();

/** The tracker of a form; one nothing tells of a document leaves nothing out. */
function trackerOf(form: DocumentForm): Tracker {
  let tracker = byControl.get(form.control);
  if (tracker === undefined) {
    tracker = createTracker(form);
    byControl.set(form.control, tracker);
  }
  return tracker;
}

/** The unanswered fields of the document `form` shows. */
export const unansweredFieldsOf = (form: {
  control: object;
}): UnansweredFields => trackerOf(form as DocumentForm);

const omit = (values: Values, names: ReadonlySet<string>): Values =>
  Object.fromEntries(Object.entries(values).filter(([key]) => !names.has(key)));

function createTracker(form: DocumentForm): Tracker {
  const changed = new Set<string>();
  // Those a save's answer left out, and what is stored as far as the answers
  // and the saves since that read have told.
  let saved: { read: Tracker["read"]; types: Tracker["read"]; known: Values } =
    { read: NO_TYPES, types: NO_TYPES, known: {} };
  // Those nobody had changed when the latest save began.
  let begun: ReadonlySet<string> = new Set();
  // What the form started from: a reset hands it new values, an edit none.
  let start: Readonly<Values> | undefined;
  let keeping = false;
  const startNow = (): Readonly<Values> =>
    start ?? form.formState.defaultValues ?? {};

  const types = (): ReadonlyMap<string, string> => {
    // A form holding unsaved work may not take a later read in: a field still
    // shown blank then counts as left out, whatever that read names.
    const from = startNow();
    const left = [...saved.types].filter(
      ([name, type]) =>
        saved.read === tracker.read ||
        !sameFieldValue(type, from[name], tracker.named[name])
    );
    return new Map([...tracker.read, ...left]);
  };
  const known = (): Values =>
    saved.read === tracker.read ? saved.known : tracker.named;
  const note = () => {
    const now = form.getValues();
    const from = startNow();
    for (const [name, type] of types()) {
      if (!sameFieldValue(type, now[name], from[name])) changed.add(name);
    }
  };
  /** The fields nobody changed, by the form as it is now. */
  const untouchedNow = (): Set<string> => {
    note();
    return new Set([...types().keys()].filter(name => !changed.has(name)));
  };

  /** Those the form shows as they are stored, as far as anything told. */
  const shownAsStored = (name: string, type: string): boolean => {
    const stored = known();
    return (
      name in stored && sameFieldValue(type, stored[name], startNow()[name])
    );
  };
  const notJudged = (): Set<string> =>
    new Set(
      [...types()].flatMap(([name, type]) =>
        shownAsStored(name, type) ? [] : [name]
      )
    );

  const tracker: Tracker = {
    read: NO_TYPES,
    fields: [],
    named: {},
    types,
    notJudged,
    startsFrom: (answer, sent) => {
      const before = known();
      const carried = Object.entries(sent).filter(([name]) => name in before);
      saved = {
        read: tracker.read,
        types: new Map(unansweredIn(tracker.fields, answer as Values)),
        known: {
          ...before,
          ...Object.fromEntries(carried),
          ...knownFrom(tracker.fields, answer as Values),
        },
      };
    },
    leavesOut: name => types().has(name),
    adopting: reset => {
      note();
      const since = [...begun].filter(name => changed.has(name));
      reset();
      for (const name of since) changed.add(name);
    },
    without: values => omit(values, untouchedNow()),
    recorded: values => {
      const untouched = untouchedNow();
      const now = form.getValues();
      const blank = [...types()].filter(
        ([name, type]) =>
          untouched.has(name) && sameFieldValue(type, values[name], now[name])
      );
      return omit(values, new Set(blank.map(([name]) => name)));
    },
    judged: values => {
      const untouched = untouchedNow();
      return omit(
        values,
        new Set([...notJudged()].filter(name => untouched.has(name)))
      );
    },
    whole: values => {
      const from = startNow();
      const missing = [...types().keys()].filter(
        name => !(name in values) && name in from
      );
      return {
        ...values,
        ...Object.fromEntries(missing.map(name => [name, from[name]])),
      };
    },
    beginSave: () => {
      const names = untouchedNow();
      begun = names;
      return values => omit(values, names);
    },
    keepingChanges: (reset, keeps = true) => {
      keeping = keeps;
      try {
        reset();
      } finally {
        keeping = false;
      }
    },
    watch: () => {
      start = form.formState.defaultValues;
      return form.subscribe({
        formState: { values: true },
        callback: ({ defaultValues }) => {
          if (defaultValues !== undefined && defaultValues !== start) {
            start = defaultValues;
            if (!keeping) changed.clear();
          }
          note();
        },
      });
    },
  };
  return tracker;
}

/** A form's rules, and the check they make of its values. */
export interface FormRules {
  resolver: Resolver<Values>;
}

/** What {@link useRulesPastUnanswered} gives a form. */
export interface RulesPastUnanswered<R extends FormRules> {
  resolver: Resolver<Values>;
  /** The rules as they are for the form now. */
  rulesNow: () => R;
  /** Tells them their form, which is made with the resolver. */
  judges: (form: DocumentForm) => void;
}

/**
 * A form's rules past the unanswered fields nobody changed: what is stored in
 * one isn't known here, so whether it may stay as it is, a `required` one among
 * them, is the server's to judge. They stay among the values a save gets, which
 * leaves them out itself.
 *
 * `rulesFor` makes the rules with the fields it is named not required; asked
 * once for each set of names, so keep it as long as what it reads.
 */
export function useRulesPastUnanswered<R extends FormRules>(
  rulesFor: (notRequired: ReadonlySet<string>) => R
): RulesPastUnanswered<R> {
  const tracker = useRef<Tracker | undefined>(undefined);
  return useMemo(() => {
    let made: { names: string; rules: R } | undefined;
    const rulesNow = (): R => {
      const names = [...(tracker.current?.notJudged() ?? [])];
      const key = names.join();
      if (made?.names !== key) {
        made = { names: key, rules: rulesFor(new Set(names)) };
      }
      return made.rules;
    };
    return {
      rulesNow,
      resolver: async (values, context, options) => {
        const known = tracker.current?.judged(values) ?? values;
        const judged = await rulesNow().resolver(known, context, options);
        // Refused: no values go on to a save.
        if (Object.keys(judged.errors).length > 0) return judged;
        const rest = omit(values, new Set(Object.keys(known)));
        return { values: { ...judged.values, ...rest }, errors: {} };
      },
      judges: form => {
        tracker.current = trackerOf(form);
      },
    };
  }, [rulesFor]);
}

/**
 * Follows `form` for the fields `document` leaves out: `null` for a document
 * not created yet. Call it right after the form is made, before any effect that
 * resets it.
 */
export function useUnansweredFields(
  form: DocumentForm,
  fields: readonly FieldConfig[],
  document: Values | null
): UnansweredFields {
  const tracker = trackerOf(form);
  tracker.fields = fields;
  tracker.read = useMemo(
    () => new Map(unansweredIn(fields, document)),
    [fields, document]
  );
  tracker.named = useMemo(
    () => knownFrom(fields, document),
    [fields, document]
  );
  useEffect(() => tracker.watch(), [tracker]);
  return tracker;
}
