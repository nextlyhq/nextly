"use client";

/**
 * Settings › AI › Instructions: what AI is told about the site, and what it
 * never sees. The brand voice, with its counter and history; the protected
 * terms; the instructions for collections, Singles and their fields, each
 * with its counter and history; and the never-send list beside what is
 * always left out.
 *
 * The page holds one draft of every part. Save changes sends each part that
 * changed to the route that owns it and nothing else, says beside a part
 * why it was refused, and reads the parts again; a part that saved stays
 * saved whatever another part met.
 *
 * @module admin/client/InstructionsPage
 */
import {
  Button,
  FormActions,
  LeaveGuard,
  PageFrame,
  PageHeader,
  toastMutationResult,
} from "@nextlyhq/plugin-sdk/admin";
import { useMemo, useRef, useState, type JSX, type RefObject } from "react";

import { textProblem } from "../../instructions/rules";
import type { ContentTypeView, InstructionTargetView } from "../contract";

import {
  changedParts,
  sameTarget,
  targetName,
  type DraftInstruction,
  type DraftPart,
  type InstructionsDraft,
  type TypesState,
} from "./instructions-model";
import { sendPart } from "./instructions-writes";
import type { InstructionForm } from "./InstructionsList";
import {
  NeverSection,
  ReadFailure,
  RulesSection,
  ToldSection,
  type Refusals,
  type TextDraft,
} from "./InstructionsSections";
import { Announcer } from "./parts";
import {
  useInstructionsDrafts,
  type Drafts,
  type InstructionsReads,
} from "./use-instructions-drafts";

/** The page's intro, as the AI settings' wording has it. */
const INTRO = "What AI is told about this site, and what it never sees.";

/** What a save that sent everything says. */
const SAVED =
  "Instructions saved. Kept as a new version in their history. Recorded in the activity log.";

/** The draft as a save sees it: its base, what is typed, and the parts that differ. */
interface DraftState {
  readonly base: InstructionsDraft;
  readonly draft: InstructionsDraft;
  /** The parts that changed; the never-send list only once it has been read. */
  readonly parts: readonly DraftPart[];
  readonly types: readonly ContentTypeView[];
  /** Asks for the parts again; the answers arrive later. */
  refetch(): void;
  /** What the server now holds of the parts sent: their base moves to it. */
  onSaved(kept: Partial<InstructionsDraft>): void;
}

/**
 * Save changes and what it leaves to say: each part's refusal, the line
 * beside the button, the announcement, and a count of saves that tells the
 * histories to read again.
 */
function useInstructionsSave(
  state: DraftState,
  voiceBox: RefObject<HTMLTextAreaElement | null>
) {
  const [saving, setSaving] = useState(false);
  // Held from the first click, so a second before the redraw sends nothing.
  const sending = useRef(false);
  const [refusals, setRefusals] = useState<Refusals>({});
  const [message, setMessage] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [said, setSaid] = useState("");

  /** Sends `parts`, each to its own route; `found` holds the refusals already known. */
  const send = async (parts: readonly DraftPart[], found: Refusals) => {
    sending.current = true;
    setSaving(true);
    let kept: Partial<InstructionsDraft> = {};
    for (const part of parts) {
      const result = await sendPart(part, state.base, state.draft, state.types);
      if (result.refused !== null) found[part] = result.refused;
      kept = { ...kept, ...result.kept };
    }
    setRefusals(found);
    state.onSaved(kept);
    state.refetch();
    setRevision(value => value + 1);
    sending.current = false;
    setSaving(false);
    const allSaved = Object.keys(found).length === 0;
    setMessage(
      allSaved ? null : "Some changes weren’t saved. Each part says why."
    );
    if (allSaved) toastMutationResult(SAVED, undefined);
  };

  const save = async () => {
    if (sending.current) return;
    if (state.parts.length === 0) {
      setSaid("Nothing has changed since the last save.");
      return;
    }
    // The brand voice is checked here first, by the server's own rule: an
    // over-long one is refused beside it and not sent, and the other parts
    // are still sent, as any part's refusal leaves the others to save.
    const voiceProblem = textProblem("brand-voice", state.draft.brandVoice);
    if (voiceProblem === null) {
      await send(state.parts, {});
      return;
    }
    voiceBox.current?.focus();
    const others = state.parts.filter(part => part !== "brand-voice");
    if (others.length > 0) {
      await send(others, { "brand-voice": voiceProblem });
      return;
    }
    setRefusals({ "brand-voice": voiceProblem });
    setMessage("Not saved: the brand voice is over 2,000 characters.");
  };

  /** A part changed: its refusal and the line beside the button no longer hold. */
  const changed = (part: DraftPart) => {
    setRefusals(({ [part]: _gone, ...rest }) => rest);
    setMessage(null);
  };

  return { saving, refusals, message, revision, said, setSaid, save, changed };
}

/**
 * Text typed into a box but not yet put in the draft: an open instruction
 * form's text, or a protected term not yet added. Leaving would lose it, so
 * it holds the leave guard as an unsaved draft does. Each box reports through
 * its own callback, the same function on every draw.
 */
function usePendingText() {
  const [boxes, setBoxes] = useState<ReadonlySet<string>>(new Set());
  const report = useMemo(() => {
    const reporter = (box: string) => (typed: boolean) =>
      setBoxes(now => {
        if (now.has(box) === typed) return now;
        const next = new Set(now);
        if (typed) next.add(box);
        else next.delete(box);
        return next;
      });
    return { form: reporter("form"), term: reporter("term") };
  }, []);
  return { pending: boxes.size > 0, report };
}

/** The instructions' list with `instruction` added at the end, or put in its own place. */
function withInstruction(
  list: readonly DraftInstruction[],
  instruction: DraftInstruction
): DraftInstruction[] {
  const known = list.some(each => sameTarget(each, instruction));
  return known
    ? list.map(each => (sameTarget(each, instruction) ? instruction : each))
    : [...list, instruction];
}

/** The page before its instructions are read: reading, or why they couldn't be. */
function FirstRead({
  error,
  retry,
}: {
  error: Error | null;
  retry: () => void;
}): JSX.Element {
  return (
    <PageFrame type="form">
      <PageHeader title="AI instructions" description={INTRO} />
      {error ? (
        <ReadFailure
          error={error}
          fallback="The instructions couldn’t be read."
          retry={retry}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          Reading the instructions…
        </p>
      )}
    </PageFrame>
  );
}

/** The page once its instructions are read, with the drafts it edits. */
function InstructionsEditor({
  reads,
  drafts,
}: {
  reads: InstructionsReads;
  drafts: Drafts;
}): JSX.Element {
  const { neverSend, content, setDrafts } = reads;
  const { base, draft } = drafts;
  const voiceBox = useRef<HTMLTextAreaElement>(null);
  const [form, setForm] = useState<InstructionForm | null>(null);
  const typing = usePendingText();
  const types = content.data?.types ?? [];
  // Until the content read answers, the pickers say so rather than offer
  // nothing as if the site had no collections.
  const typesState: TypesState =
    content.data !== undefined
      ? "ready"
      : content.error === null
        ? "reading"
        : "failed";
  const listRead = drafts.neverSend !== null;
  const parts = changedParts(base, draft).filter(
    part => part !== "never-send" || listRead
  );
  const edit = (next: Partial<InstructionsDraft>) =>
    setDrafts(now =>
      now === null ? now : { ...now, draft: { ...now.draft, ...next } }
    );
  const saver = useInstructionsSave(
    {
      base,
      draft,
      parts,
      types,
      refetch: () => {
        reads.instructions.refetch();
        neverSend.refetch();
      },
      onSaved: kept =>
        setDrafts(now =>
          now === null ? now : { ...now, base: { ...now.base, ...kept } }
        ),
    },
    voiceBox
  );
  const text: TextDraft = draft;
  const change = (next: Partial<TextDraft>, part: DraftPart) => {
    edit(next);
    saver.changed(part);
  };
  const dirty = parts.length > 0;

  return (
    <LeaveGuard isDirty={dirty || typing.pending || saver.saving}>
      <PageHeader title="AI instructions" description={INTRO} />
      <div className="grid gap-8">
        <ToldSection
          text={text}
          refusals={saver.refusals}
          revision={saver.revision}
          voiceBox={voiceBox}
          onChange={change}
          onTermTyped={typing.report.term}
          onRestored={() => {
            saver.setSaid(
              "The earlier brand voice is back in the box. Save changes to keep it."
            );
            voiceBox.current?.focus();
          }}
        />
        <RulesSection
          instructions={text.instructions}
          saved={base.instructions}
          types={types}
          typesState={typesState}
          typesError={content.error}
          retryTypes={() => void content.refetch()}
          form={form}
          revision={saver.revision}
          refused={saver.refusals.instructions}
          onForm={setForm}
          onDone={instruction => {
            change(
              { instructions: withInstruction(text.instructions, instruction) },
              "instructions"
            );
            setForm(null);
          }}
          onFormTyped={typing.report.form}
          onRemove={(target: InstructionTargetView) => {
            change(
              {
                instructions: text.instructions.filter(
                  each => !sameTarget(each, target)
                ),
              },
              "instructions"
            );
            setForm(null);
            saver.setSaid(
              `The instruction for ${targetName(types, target)} is removed once you save.`
            );
          }}
        />
        <NeverSection
          list={listRead ? draft.neverSend : null}
          error={neverSend.error}
          retry={() => void neverSend.refetch()}
          types={types}
          typesState={typesState}
          refused={saver.refusals["never-send"] ?? null}
          onChange={next => {
            edit({ neverSend: next });
            saver.changed("never-send");
          }}
        />
      </div>
      <FormActions
        dirty={dirty || saver.message !== null}
        {...(saver.message === null ? {} : { message: saver.message })}
      >
        <Button
          type="button"
          aria-disabled={saver.saving || undefined}
          onClick={() => void saver.save()}
        >
          {saver.saving ? "Saving…" : "Save changes"}
        </Button>
      </FormActions>
      <Announcer message={saver.said} />
    </LeaveGuard>
  );
}

export function AIInstructionsPage(): JSX.Element {
  const reads = useInstructionsDrafts();
  const { instructions, drafts } = reads;
  if (drafts === null) {
    return (
      <FirstRead
        error={instructions.error}
        retry={() => void instructions.refetch()}
      />
    );
  }
  return (
    <PageFrame type="form">
      <InstructionsEditor reads={reads} drafts={drafts} />
    </PageFrame>
  );
}
