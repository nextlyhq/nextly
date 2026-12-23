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
import { useRef, useState, type JSX, type RefObject } from "react";

import { textProblem } from "../../instructions/rules";
import {
  AI_ROUTES,
  type ContentTypeView,
  type ContentView,
  type InstructionsAnswer,
  type InstructionTargetView,
  type NeverSendAnswer,
  type NeverSendEntry,
} from "../contract";

import {
  changedParts,
  draftOf,
  sameTarget,
  targetName,
  type DraftInstruction,
  type DraftPart,
  type InstructionsDraft,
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
import { isFresh, useAIRead } from "./reads";

/** The page's intro, as the AI settings' wording has it. */
const INTRO = "What AI is told about this site, and what it never sees.";

/** What a save that sent everything says. */
const SAVED =
  "Instructions saved. Kept as a new version in their history. Recorded in the activity log.";

/** The page's reads, and the draft each starts from once freshly read. */
function useInstructionsDrafts() {
  const instructions = useAIRead<InstructionsAnswer>(AI_ROUTES.instructions, {
    fresh: true,
  });
  const neverSend = useAIRead<NeverSendAnswer>(AI_ROUTES.neverSend, {
    fresh: true,
  });
  const content = useAIRead<ContentView>(AI_ROUTES.contentView);
  const [text, setText] = useState<TextDraft | null>(null);
  const [list, setList] = useState<readonly NeverSendEntry[] | null>(null);
  // Each draft starts from a finished read, never from an answer still being
  // read again, and is kept as typed through later reads.
  if (text === null && instructions.data && isFresh(instructions)) {
    const { neverSend: _none, ...rest } = draftOf(instructions.data, []);
    setText(rest);
  }
  if (list === null && neverSend.data && isFresh(neverSend)) {
    setList(
      neverSend.data.fields.map(({ collection, field }) => ({
        collection,
        field,
      }))
    );
  }
  return { instructions, neverSend, content, text, setText, list, setList };
}

/**
 * What a save kept, laid over the answers it started from: each part as it
 * now stands on the server, those that saved as they were sent. A read asked
 * for again answers later than the save, and until it does the page would
 * otherwise compare the draft with the answer from before the save and call
 * the saved parts unsaved. Each answer's object is kept, so the parts it
 * holds are laid over it only until the read answers anew.
 */
interface Kept {
  readonly instructions: InstructionsAnswer;
  readonly neverSend: NeverSendAnswer | undefined;
  readonly read: InstructionsDraft;
}

/** The parts as last read, with what a save kept laid over the answers it started from. */
function withKept(
  read: InstructionsDraft,
  kept: Kept | null,
  answers: Pick<Kept, "instructions" | "neverSend">
): InstructionsDraft {
  if (kept === null) return read;
  const { neverSend, ...text } = kept.read;
  return {
    ...read,
    ...(kept.instructions === answers.instructions ? text : {}),
    ...(kept.neverSend === answers.neverSend ? { neverSend } : {}),
  };
}

/** `read` with each part that saved as `draft` holds it. */
function afterSave(
  read: InstructionsDraft,
  draft: InstructionsDraft,
  saved: readonly DraftPart[]
): InstructionsDraft {
  const has = (part: DraftPart) => saved.includes(part);
  return {
    brandVoice: has("brand-voice") ? draft.brandVoice : read.brandVoice,
    protectedTerms: has("protected-terms")
      ? draft.protectedTerms
      : read.protectedTerms,
    instructions: has("instructions") ? draft.instructions : read.instructions,
    neverSend: has("never-send") ? draft.neverSend : read.neverSend,
  };
}

/** The draft as a save sees it: what was read, what is typed, and the parts that differ. */
interface DraftState {
  readonly read: InstructionsDraft;
  readonly draft: InstructionsDraft;
  /** The parts that changed; the never-send list only once it has been read. */
  readonly parts: readonly DraftPart[];
  readonly types: readonly ContentTypeView[];
  /** The answers `read` comes from. */
  readonly answers: Pick<Kept, "instructions" | "neverSend">;
  /** Asks for the parts again; the answers arrive later. */
  refetch(): void;
  /** What a save kept, until the reads answer again. */
  onKept(kept: Kept): void;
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

  const send = async () => {
    sending.current = true;
    setSaving(true);
    const found: Refusals = {};
    const saved: DraftPart[] = [];
    for (const part of state.parts) {
      const why = await sendPart(part, state.read, state.draft, state.types);
      if (why === null) saved.push(part);
      else found[part] = why;
    }
    setRefusals(found);
    state.onKept({
      ...state.answers,
      read: afterSave(state.read, state.draft, saved),
    });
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
    // The brand voice is checked first, by the server's own rule: an
    // over-long one sends nothing at all.
    const voiceProblem = textProblem("brand-voice", state.draft.brandVoice);
    if (voiceProblem !== null) {
      setRefusals({ "brand-voice": voiceProblem });
      setMessage("Not saved: the brand voice is over 2,000 characters.");
      voiceBox.current?.focus();
      return;
    }
    await send();
  };

  /** A part changed: its refusal and the line beside the button no longer hold. */
  const changed = (part: DraftPart) => {
    setRefusals(({ [part]: _gone, ...rest }) => rest);
    setMessage(null);
  };

  return { saving, refusals, message, revision, said, setSaid, save, changed };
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
  text,
  answer,
}: {
  reads: ReturnType<typeof useInstructionsDrafts>;
  text: TextDraft;
  answer: InstructionsAnswer;
}): JSX.Element {
  const { neverSend, content, list } = reads;
  const voiceBox = useRef<HTMLTextAreaElement>(null);
  const [form, setForm] = useState<InstructionForm | null>(null);
  const [kept, setKept] = useState<Kept | null>(null);
  // Text typed in the open instruction form, not yet in the draft.
  const [formTyped, setFormTyped] = useState(false);
  const types = content.data?.types ?? [];
  const readList = neverSend.data?.fields ?? [];
  const answers = { instructions: answer, neverSend: neverSend.data };
  const read = withKept(draftOf(answer, readList), kept, answers);
  const draft: InstructionsDraft = { ...text, neverSend: list ?? readList };
  const parts = changedParts(read, draft).filter(
    part => part !== "never-send" || list !== null
  );
  const saver = useInstructionsSave(
    {
      read,
      draft,
      parts,
      types,
      answers,
      refetch: () => {
        reads.instructions.refetch();
        neverSend.refetch();
      },
      onKept: setKept,
    },
    voiceBox
  );
  const change = (next: Partial<TextDraft>, part: DraftPart) => {
    reads.setText({ ...text, ...next });
    saver.changed(part);
  };
  const dirty = parts.length > 0;

  return (
    <LeaveGuard isDirty={dirty || formTyped || saver.saving}>
      <PageHeader title="AI instructions" description={INTRO} />
      <div className="grid gap-8">
        <ToldSection
          text={text}
          refusals={saver.refusals}
          revision={saver.revision}
          voiceBox={voiceBox}
          onChange={change}
          onRestored={() => {
            saver.setSaid(
              "The earlier brand voice is back in the box. Save changes to keep it."
            );
            voiceBox.current?.focus();
          }}
        />
        <RulesSection
          instructions={text.instructions}
          saved={read.instructions}
          types={types}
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
          onFormTyped={setFormTyped}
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
          list={list}
          error={neverSend.error}
          retry={() => void neverSend.refetch()}
          types={types}
          refused={saver.refusals["never-send"] ?? null}
          onChange={next => {
            reads.setList(next);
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
  const { instructions, text } = reads;
  if (text === null || instructions.data === undefined) {
    return (
      <FirstRead
        error={instructions.error}
        retry={() => void instructions.refetch()}
      />
    );
  }
  return (
    <PageFrame type="form">
      <InstructionsEditor
        reads={reads}
        text={text}
        answer={instructions.data}
      />
    </PageFrame>
  );
}
