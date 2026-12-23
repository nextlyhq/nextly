"use client";

/**
 * The Instructions page's three parts, each drawn from the draft and
 * changing it: what AI is told (the brand voice and the protected terms),
 * the instructions for collections and fields, and what AI never sees.
 *
 * @module admin/client/InstructionsSections
 */
import { apiErrorMessage, Button } from "@nextlyhq/plugin-sdk/admin";
import { useId, type JSX, type RefObject } from "react";

import type {
  ContentTypeView,
  InstructionTargetView,
  NeverSendEntry,
} from "../contract";

import {
  CountedText,
  PageSection,
  RowsCard,
  SettingRow,
} from "./instruction-parts";
import type {
  DraftInstruction,
  DraftPart,
  InstructionsDraft,
  TypesState,
} from "./instructions-model";
import { InstructionsList, type InstructionForm } from "./InstructionsList";
import { NeverSendEditor, TermsEditor } from "./ListEditors";
import { Refusal } from "./parts";
import { VersionHistory } from "./VersionHistory";

/** Why each part was refused, by part. */
export type Refusals = Partial<Record<DraftPart, string>>;

/** The draft's parts other than the never-send list, which is read on its own. */
export type TextDraft = Omit<InstructionsDraft, "neverSend">;

/** A part that couldn't be read, with a way to ask again. */
export function ReadFailure({
  error,
  fallback,
  retry,
}: {
  error: Error;
  fallback: string;
  retry: () => void;
}): JSX.Element {
  return (
    <div className="grid justify-items-start gap-2">
      <Refusal>{apiErrorMessage(error, fallback)}</Refusal>
      <Button type="button" variant="outline" size="sm" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

/** What AI is told: the brand voice, with its counter and history, and the protected terms. */
export function ToldSection({
  text,
  refusals,
  revision,
  voiceBox,
  onChange,
  onRestored,
  onTermTyped,
}: {
  text: TextDraft;
  refusals: Refusals;
  revision: number;
  voiceBox: RefObject<HTMLTextAreaElement | null>;
  onChange: (next: Partial<TextDraft>, part: DraftPart) => void;
  onRestored: () => void;
  /** Whether a protected term is typed but not yet added. */
  onTermTyped: (typed: boolean) => void;
}): JSX.Element {
  const voiceId = useId();
  const refusalId = useId();
  const voiceRefused = refusals["brand-voice"];
  return (
    <PageSection id="ai-told" title="What AI is told">
      <RowsCard>
        <SettingRow
          label="Brand voice"
          labelId={`${voiceId}-label`}
          labelFor={voiceId}
          description="Sent with every AI task that writes text, before your content."
        >
          <CountedText
            id={voiceId}
            name="Brand voice"
            value={text.brandVoice}
            textRef={voiceBox}
            {...(voiceRefused === undefined ? {} : { refusalId })}
            onChange={value => onChange({ brandVoice: value }, "brand-voice")}
            beside={
              <VersionHistory
                part={{ part: "brand-voice" }}
                partName="Brand voice"
                current={text.brandVoice}
                revision={revision}
                onRestore={restored => {
                  onChange({ brandVoice: restored }, "brand-voice");
                  onRestored();
                }}
              />
            }
          />
          {voiceRefused === undefined ? null : (
            <Refusal id={refusalId}>{voiceRefused}</Refusal>
          )}
        </SettingRow>
        <SettingRow
          label="Protected terms"
          labelId="ai-terms-label"
          description="Never changed or translated, such as product names."
        >
          <TermsEditor
            labelId="ai-terms-label"
            terms={text.protectedTerms}
            refused={refusals["protected-terms"] ?? null}
            onChange={terms =>
              onChange({ protectedTerms: terms }, "protected-terms")
            }
            onTyped={onTermTyped}
          />
        </SettingRow>
      </RowsCard>
    </PageSection>
  );
}

/** Moves focus to the instructions' heading, once the list is drawn again. */
function focusRulesHeading(): void {
  requestAnimationFrame(() => document.getElementById("ai-rules")?.focus());
}

/** The instructions for collections and fields, with the form that adds, edits and removes one. */
export function RulesSection({
  instructions,
  saved,
  types,
  typesState,
  typesError,
  retryTypes,
  form,
  revision,
  refused,
  onForm,
  onDone,
  onRemove,
  onFormTyped,
}: {
  instructions: readonly DraftInstruction[];
  saved: readonly InstructionTargetView[];
  types: readonly ContentTypeView[];
  typesState: TypesState;
  typesError: Error | null;
  retryTypes: () => void;
  form: InstructionForm | null;
  revision: number;
  refused: string | undefined;
  onForm: (form: InstructionForm | null) => void;
  onDone: (instruction: DraftInstruction) => void;
  onRemove: (target: InstructionTargetView) => void;
  onFormTyped: (typed: boolean) => void;
}): JSX.Element {
  return (
    <PageSection
      id="ai-rules"
      title="Instructions for collections and fields"
      description="Sent only when a task works on that collection or field. Up to 2,000 characters each, with their own history."
    >
      {typesError === null ? null : (
        <ReadFailure
          error={typesError}
          fallback="The site’s collections couldn’t be read."
          retry={retryTypes}
        />
      )}
      <InstructionsList
        instructions={instructions}
        saved={saved}
        types={types}
        typesState={typesState}
        form={form}
        revision={revision}
        onForm={onForm}
        onDone={onDone}
        onRemove={onRemove}
        onFormTyped={onFormTyped}
        focusHeading={focusRulesHeading}
      />
      {refused === undefined ? null : <Refusal>{refused}</Refusal>}
    </PageSection>
  );
}

/**
 * What AI never sees: the never-send list once read, or why it couldn't be
 * read, with Try again. A list not read is never offered for editing, so a
 * save can't replace one it hasn't seen.
 */
export function NeverSection({
  list,
  error,
  retry,
  types,
  typesState,
  refused,
  onChange,
}: {
  list: readonly NeverSendEntry[] | null;
  error: Error | null;
  retry: () => void;
  types: readonly ContentTypeView[];
  typesState: TypesState;
  refused: string | null;
  onChange: (list: readonly NeverSendEntry[]) => void;
}): JSX.Element {
  const body =
    list !== null ? (
      <NeverSendEditor
        list={list}
        types={types}
        typesState={typesState}
        refused={refused}
        onChange={onChange}
      />
    ) : error !== null ? (
      <ReadFailure
        error={error}
        fallback="The never-send list couldn’t be read."
        retry={retry}
      />
    ) : (
      <p className="text-sm text-muted-foreground">Reading…</p>
    );
  return (
    <PageSection id="ai-never" title="What AI never sees">
      <RowsCard>
        <SettingRow
          label="Never sent"
          labelId="ai-never-label"
          description="AI tasks leave these out of every request, whatever the task asks. Each time, the run records that it did."
        >
          {body}
        </SettingRow>
      </RowsCard>
    </PageSection>
  );
}
