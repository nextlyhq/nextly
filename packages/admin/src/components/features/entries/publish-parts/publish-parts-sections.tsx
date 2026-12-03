"use client";

/**
 * Sections a plugin adds to "Choose what to publish…": something of its own
 * the chosen parts would put live, said beside them, and a step run before
 * they go live.
 *
 * The dialog publishes stored languages and shared fields itself, past the
 * editor's own Publish, so a question a plugin asks before that Publish
 * (`useBeforeDocumentAction`) never reaches it. A section is that question
 * here: drawn under the parts with the parts as chosen, kept current as the
 * choice changes, and able to hold the publish until it has its answer
 * (`useBeforePublishParts`). One dialog, one Confirm.
 *
 * A component inside the document editor registers its section while mounted
 * (`usePublishPartsSection`); the page that draws the dialog holds the list
 * (`PublishPartsSectionsHost`), since it draws the dialog beside the editor.
 * The dialog draws no words of a section's: the section owns all of them.
 *
 * @experimental Until publishing per language is complete.
 *
 * @module components/features/entries/publish-parts/publish-parts-sections
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type JSX,
  type ReactNode,
} from "react";

/** The document a publish of chosen parts moves. */
export type PublishPartsDocument =
  | { readonly kind: "collection"; readonly slug: string; readonly id: string }
  | { readonly kind: "single"; readonly slug: string };

/** The parts a publish puts live. */
export interface PublishPartsChosen {
  /** The languages chosen, in the order the app configures them. */
  readonly locales: readonly string[];
  /**
   * Whether the shared fields go live: chosen, or taken by a first publish,
   * which always puts them live with the languages.
   */
  readonly shared: boolean;
}

/** @experimental What a section is drawn with. */
export interface PublishPartsSectionProps extends PublishPartsChosen {
  /** The document the dialog publishes. */
  readonly document: PublishPartsDocument;
}

/**
 * @experimental A section of "Choose what to publish…": a component drawn
 * under the parts while a publish is chosen, given what is chosen.
 */
export type PublishPartsSection = ComponentType<PublishPartsSectionProps>;

/**
 * @experimental A step run once the person confirms, before the chosen parts
 * go live, with the parts as sent. It may wait (for an answer still on its
 * way) and act on the server. Throwing an `AbortError` keeps the dialog open
 * with nothing published; any other error is said in the dialog, which stays
 * open too. `signal` aborts where the person closes the dialog meanwhile: a
 * step checks it before it acts on the server, and nothing goes live after.
 */
export type BeforePublishParts = (
  chosen: PublishPartsChosen,
  signal: AbortSignal
) => void | Promise<void>;

interface SectionsRegistry {
  readonly sections: readonly PublishPartsSection[];
  readonly register: (section: PublishPartsSection) => () => void;
}

const SectionsContext = createContext<SectionsRegistry | null>(null);

/**
 * Holds the sections registered inside the document editor, for the dialog
 * the page draws beside it. A page drawing "Choose what to publish…" wraps
 * the editor and the dialog in one.
 */
export function PublishPartsSectionsHost({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const [sections, setSections] = useState<readonly PublishPartsSection[]>([]);
  const register = useCallback((section: PublishPartsSection) => {
    setSections(current => [...current, section]);
    return () => {
      setSections(current => {
        // One registration taken back, even where the same section is
        // registered twice.
        const at = current.indexOf(section);
        return at === -1
          ? current
          : [...current.slice(0, at), ...current.slice(at + 1)];
      });
    };
  }, []);
  const value = useMemo(() => ({ sections, register }), [sections, register]);
  return (
    <SectionsContext.Provider value={value}>
      {children}
    </SectionsContext.Provider>
  );
}

/**
 * @experimental Draw `section` in "Choose what to publish…" while the caller
 * is mounted; `null` draws none. Pass a component made once, not one made on
 * each render: a new component is a new section, drawn afresh. Outside a page
 * that draws the dialog, nothing is registered.
 */
export function usePublishPartsSection(
  section: PublishPartsSection | null
): void {
  const register = useContext(SectionsContext)?.register;
  useEffect(
    () => (section === null ? undefined : register?.(section)),
    [register, section]
  );
}

/** The sections registered for the dialog, in the order they registered. */
function usePublishPartsSections(): readonly PublishPartsSection[] {
  return useContext(SectionsContext)?.sections ?? [];
}

const StepsContext = createContext<Set<{
  current: BeforePublishParts;
}> | null>(null);

/**
 * @experimental Run `step` once the person confirms the publish, before the
 * chosen parts go live, while the calling section is drawn. The latest `step`
 * is the one run.
 */
export function useBeforePublishParts(step: BeforePublishParts): void {
  const steps = useContext(StepsContext);
  const latest = useRef(step);
  useEffect(() => {
    latest.current = step;
  });
  useEffect(() => {
    if (steps === null) return undefined;
    const entry = latest;
    steps.add(entry);
    return () => {
      steps.delete(entry);
    };
  }, [steps]);
}

/**
 * The registered sections, drawn with the parts as chosen, and the steps they
 * give, run by `before` in the order they were drawn.
 */
export function usePartsSections(): {
  /** Runs every drawn section's step with the parts as sent. */
  before: (chosen: PublishPartsChosen, signal: AbortSignal) => Promise<void>;
  /** Draws the sections, or nothing where none is registered. */
  draw: (props: PublishPartsSectionProps) => ReactNode;
} {
  const sections = usePublishPartsSections();
  const steps = useRef(new Set<{ current: BeforePublishParts }>());
  // The live set, so a step a section registers while an earlier one waits
  // (a section whose code arrives meanwhile) runs too, once, in its turn.
  const before = useCallback(
    async (chosen: PublishPartsChosen, signal: AbortSignal) => {
      for (const step of steps.current) await step.current(chosen, signal);
    },
    []
  );
  const draw = useCallback(
    (props: PublishPartsSectionProps): ReactNode =>
      sections.length === 0 ? null : (
        <StepsContext.Provider value={steps.current}>
          {sections.map((Section, index) => (
            // Keyed by place: the same component registered twice is drawn
            // twice, as registered.
            <Section key={index} {...props} />
          ))}
        </StepsContext.Provider>
      ),
    [sections]
  );
  return { before, draw };
}
