"use client";

/**
 * The top of the Models page: whether AI is set up and working, Test my key,
 * and what the last test found, line by line.
 *
 * The button stays focusable while a test runs (`aria-disabled`, never
 * `disabled`), so focus isn't lost; when the test ends, focus moves to the
 * status heading and the result is said once, politely.
 *
 * @module admin/client/StatusCard
 */
import { Button } from "@nextlyhq/plugin-sdk/admin";
import type { AIKeyTestCheck, AIModelRole } from "nextly/ai-contract";
import { useEffect, useRef, useState, type JSX } from "react";

import { ROLE_ORDER } from "../contract";

import { Announcer, Disclosure, Panel, Refusal } from "./parts";
import { count, ROLE_WORDS, usd } from "./words";

/** What the card says of a test the settings changed under. */
const STALE_TEST =
  "The settings changed while the test ran. Press Test my key again.";

/** What Test my key came to: the checks it ran, or why it was refused. */
export type KeyTestOutcome =
  | {
      readonly checks: readonly AIKeyTestCheck[];
      /**
       * Whether the settings it tested are still the settings, asked as the
       * report is published: a save between the answer and the publish
       * leaves it stale.
       */
      readonly stillCurrent?: () => boolean;
    }
  | { readonly refused: string };

/** A finished test: its lines, and when it ended. */
export interface FinishedTest {
  readonly checks: readonly AIKeyTestCheck[];
  readonly at: Date;
}

/** What the status says, decided from the providers and the last test. */
export interface StatusFacts {
  readonly providers: number;
  readonly rolesWithModel: number;
  /** A provider whose server variable isn't set and which has no saved key: its variable. */
  readonly waitingFor: string | null;
  /** A provider whose saved key can't be read, by name. */
  readonly unreadable: string | null;
}

/** How many lines passed, failed and weren't tested, and what the test cost. */
function tally(checks: readonly AIKeyTestCheck[]): {
  passed: number;
  failed: number;
  notTested: number;
  costMicroUsd: number;
} {
  return {
    passed: checks.filter(check => check.result === "passed").length,
    failed: checks.filter(check => check.result === "failed").length,
    notTested: checks.filter(check => check.result === "not-tested").length,
    costMicroUsd: checks.reduce(
      (sum, check) => sum + (check.costMicroUsd ?? 0),
      0
    ),
  };
}

/** `10:02`, in the reader's own time. */
function clock(at: Date): string {
  return at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

/**
 * The day a test ran, as the card says it: `today`, or `20 November` for a
 * report kept on a page left open past midnight.
 */
function testDay(at: Date): string {
  return at.toDateString() === new Date().toDateString()
    ? "today"
    : at.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
}

/** When a test ran, after "tested": `today at 10:02`, `on 20 November at 10:02`. */
function testedWhen(at: Date): string {
  const day = testDay(at);
  return `${day === "today" ? day : `on ${day}`} at ${clock(at)}`;
}

/** The codes a check fails with when the key is what's wrong. */
const KEY_FAULTS: ReadonlySet<string> = new Set([
  "AI_KEY_REFUSED",
  "AI_KEY_MISSING",
  "AI_KEY_UNREADABLE",
]);

/** "1 check", "2 checks". */
function checks(n: number): string {
  return `${count(n)} check${n === 1 ? "" : "s"}`;
}

/** The status heading and the line under it. */
export function statusWords(
  facts: StatusFacts,
  test: FinishedTest | null,
  nameOf: (provider: string) => string
): { title: string; meta: string; tone: "ok" | "problem" | "quiet" } {
  const summary = `${count(facts.providers)} provider${facts.providers === 1 ? "" : "s"} · ${facts.rolesWithModel} of 5 roles have a model`;
  const failedLine = test?.checks.find(check => check.result === "failed");
  // A check refused by a used-up budget never reached the provider, so the
  // key isn't the thing to fix.
  if (failedLine?.code === "AI_BUDGET_USED_UP") {
    return {
      tone: "problem",
      title: "AI isn’t working: a budget is used up",
      meta: "Test my key counts against the budgets too. Raise the budget in Settings › AI › Usage, then test again.",
    };
  }
  if (failedLine) {
    const failures = tally(test?.checks ?? []).failed;
    return {
      tone: "problem",
      title: `AI isn’t working: ${checks(failures)} failed`,
      // The key is named only where it's what failed; any other failure
      // (a model that can't read images, a provider down) says its own reason.
      meta: KEY_FAULTS.has(failedLine.code ?? "")
        ? `Tasks that use ${nameOf(failedLine.provider)} are refused until its key works.`
        : failedLine.message,
    };
  }
  if (facts.unreadable !== null) {
    return {
      tone: "problem",
      title: "AI isn’t working",
      meta: `Tasks that use ${facts.unreadable} are refused until its key works.`,
    };
  }
  if (facts.waitingFor !== null) {
    return {
      tone: "quiet",
      title: "AI isn’t working yet",
      meta: `Set ${facts.waitingFor} where the site is deployed, then restart the site and press Test my key.`,
    };
  }
  // Working only once a check passed: a test whose every check was not
  // tested (no role has a model, so nothing was asked) proves nothing.
  if (test !== null && tally(test.checks).passed > 0) {
    return {
      tone: "ok",
      title: "AI is set up and working",
      meta: `${summary} · tested ${testedWhen(test.at)}`,
    };
  }
  if (test !== null) {
    return {
      tone: "quiet",
      title: "AI is set up",
      meta: `${summary} · nothing could be tested: give a role a model, then press Test my key`,
    };
  }
  return {
    tone: "quiet",
    title: "AI is set up",
    meta: `${summary} · not tested yet`,
  };
}

/** The lines in the order the page lists them: providers, then roles in order, each fallback after its role. */
export function orderedChecks(
  list: readonly AIKeyTestCheck[]
): AIKeyTestCheck[] {
  const rank = (check: AIKeyTestCheck): number =>
    check.kind === "provider"
      ? -1
      : ROLE_ORDER.indexOf(check.role as AIModelRole) * 2 +
        (check.fallback ? 1 : 0);
  return [...list].sort((a, b) => rank(a) - rank(b));
}

/** What a line is of: a provider's key, or a role's model. */
function lineWhat(
  check: AIKeyTestCheck,
  nameOf: (provider: string) => string
): JSX.Element {
  if (check.kind === "provider" || check.role === null) {
    return <span>{nameOf(check.provider)} key</span>;
  }
  const role = ROLE_WORDS[check.role].name;
  return (
    <span>
      {check.fallback ? `${role} fallback` : role}{" "}
      <span className="break-all font-mono">{check.model}</span> ·{" "}
      {nameOf(check.provider)}
    </span>
  );
}

const RESULT_WORDS = {
  passed: "Passed",
  failed: "Failed",
  "not-tested": "Not tested",
} as const;

/** A mark for each result, beside its hidden word. */
function ResultMark({
  result,
}: {
  result: AIKeyTestCheck["result"];
}): JSX.Element {
  const tone =
    result === "passed"
      ? "text-success-text"
      : result === "failed"
        ? "text-danger-text"
        : "text-muted-foreground";
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`mt-0.5 h-4 w-4 shrink-0 ${tone}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <circle cx="12" cy="12" r="10" />
      {result === "passed" ? <path d="m8 12 3 3 5-6" /> : null}
      {result === "failed" ? <path d="m15 9-6 6M9 9l6 6" /> : null}
      {result === "not-tested" ? <path d="M8 12h8" /> : null}
    </svg>
  );
}

interface TestResultsProps {
  test: FinishedTest;
  nameOf: (provider: string) => string;
  /** Enter a provider's key again, for a line whose saved key can't be read. */
  onEnterKeyAgain: (provider: string) => void;
}

/** Each line of a finished test: what, how it went, time and cost, and what to do. */
function TestResults({
  test,
  nameOf,
  onEnterKeyAgain,
}: TestResultsProps): JSX.Element {
  return (
    <ul className="grid gap-3">
      {orderedChecks(test.checks).map((check, index) => (
        <li key={index} className="flex gap-2 text-sm">
          <ResultMark result={check.result} />
          <div className="grid min-w-0 gap-1">
            <p className="text-foreground">
              <span className="sr-only">{RESULT_WORDS[check.result]}: </span>
              {lineWhat(check, nameOf)}
              {check.result === "passed" && check.ms !== null ? (
                <span className="text-muted-foreground">
                  {" "}
                  · {(check.ms / 1000).toFixed(1)} s
                  {check.costMicroUsd === null
                    ? ""
                    : ` · ${usd(check.costMicroUsd)}`}
                </span>
              ) : null}
            </p>
            {check.result === "passed" ? null : (
              <p className="text-muted-foreground">
                {check.message}
                {check.code === null ? null : (
                  <span className="ml-1 font-mono text-xs">{check.code}</span>
                )}
              </p>
            )}
            {check.code === null ? null : (
              <div className="flex flex-wrap items-center gap-3">
                {check.code === "AI_KEY_UNREADABLE" ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onEnterKeyAgain(check.provider)}
                  >
                    Enter the key again
                  </Button>
                ) : null}
                {check.docs === null ? null : (
                  <a
                    href={check.docs}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sm text-foreground underline underline-offset-2"
                  >
                    What to do ({check.code})
                  </a>
                )}
              </div>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The summary of a finished test, as its strip says it. */
export function testSummary(test: FinishedTest): string {
  const t = tally(test.checks);
  const parts =
    t.failed > 0
      ? [
          `${count(t.failed)} failed`,
          `${count(t.passed)} passed`,
          `${count(t.notTested)} not tested`,
        ]
      : [
          `${count(t.passed)} passed`,
          `${count(t.notTested)} not tested`,
          t.costMicroUsd > 0 && t.costMicroUsd < 10_000
            ? "under $0.01 estimated"
            : `${usd(t.costMicroUsd)} estimated`,
        ];
  return `Test my key, ${testDay(test.at)} at ${clock(test.at)}: ${parts.join(" · ")}`;
}

/** What is said aloud when a test ends. */
function testAnnouncement(test: FinishedTest): string {
  const t = tally(test.checks);
  return t.failed > 0
    ? `${checks(t.failed)} failed. ${count(t.passed)} passed.`
    : `${checks(t.passed)} passed. ${count(t.notTested)} not tested.`;
}

/** The heading's classes: the problem tone where AI isn't working. */
function headingClass(tone: "ok" | "problem" | "quiet"): string {
  const colour = tone === "problem" ? "text-danger-text" : "text-foreground";
  return `text-base font-semibold ${colour} outline-none focus-visible:ring-2 focus-visible:ring-ring`;
}

/** A finished test's summary, and its lines behind a disclosure. */
function TestStrip({
  test,
  open,
  onToggle,
  nameOf,
  onEnterKeyAgain,
}: {
  test: FinishedTest;
  open: boolean;
  onToggle: () => void;
  nameOf: (provider: string) => string;
  onEnterKeyAgain: (provider: string) => void;
}): JSX.Element {
  return (
    <div className="grid gap-3 border-t border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-foreground">{testSummary(test)}</p>
        <Disclosure open={open} controls="ai-test-results" onToggle={onToggle}>
          {open ? "Hide results" : "Show results"}
        </Disclosure>
      </div>
      {open ? (
        <div id="ai-test-results">
          <TestResults
            test={test}
            nameOf={nameOf}
            onEnterKeyAgain={onEnterKeyAgain}
          />
        </div>
      ) : null}
    </div>
  );
}

export interface StatusCardProps {
  facts: StatusFacts;
  nameOf: (provider: string) => string;
  /** Run Test my key: the answer's lines, or why the request was refused. */
  runTest: () => Promise<KeyTestOutcome>;
  onEnterKeyAgain: (provider: string) => void;
  /** The last finished test, kept by the page across re-renders. */
  test: FinishedTest | null;
  onTested: (test: FinishedTest) => void;
}

/** What Test my key left to say beside the button: why it was refused, or that it went stale. */
type KeyTestAside =
  | { kind: "refused"; text: string }
  | { kind: "stale" }
  | null;

/** The line beside the button for a test that left no report. */
function TestAside({ aside }: { aside: KeyTestAside }): JSX.Element | null {
  if (aside === null) return null;
  return aside.kind === "refused" ? (
    <div className="px-4 pb-4">
      <Refusal>{aside.text}</Refusal>
    </div>
  ) : (
    <p className="px-4 pb-4 text-sm text-muted-foreground">{STALE_TEST}</p>
  );
}

/**
 * Running Test my key: busy while it runs, then its report handed up, or
 * the reason it left none (a refusal, or settings changed under it) kept to
 * say beside the button.
 */
function useKeyTest(
  runTest: () => Promise<KeyTestOutcome>,
  onTested: (test: FinishedTest) => void
) {
  const [running, setRunning] = useState(false);
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState("");
  const [aside, setAside] = useState<KeyTestAside>(null);
  const finished = useRef(false);
  const press = async () => {
    if (running) return;
    setRunning(true);
    setAside(null);
    // Cleared as each test starts, so a result worded as the last one is
    // still announced when it comes.
    setSaid("");
    const outcome = await runTest();
    setRunning(false);
    if ("refused" in outcome) {
      setAside({ kind: "refused", text: outcome.refused });
      return;
    }
    // Checked in the same step as the publish below, with no wait between.
    if (outcome.stillCurrent?.() === false) {
      setAside({ kind: "stale" });
      setSaid(STALE_TEST);
      return;
    }
    const done: FinishedTest = { checks: outcome.checks, at: new Date() };
    finished.current = true;
    // A failure opens the results by itself: they say what to do.
    setOpen(tally(outcome.checks).failed > 0);
    setSaid(testAnnouncement(done));
    onTested(done);
  };
  return { running, open, setOpen, said, aside, finished, press };
}

export function StatusCard({
  facts,
  nameOf,
  runTest,
  onEnterKeyAgain,
  test,
  onTested,
}: StatusCardProps): JSX.Element {
  const keyTest = useKeyTest(runTest, onTested);
  const heading = useRef<HTMLHeadingElement>(null);
  const words = statusWords(facts, test, nameOf);
  const { running, aside, open, setOpen, said, finished } = keyTest;

  useEffect(() => {
    if (!finished.current) return;
    finished.current = false;
    heading.current?.focus();
  }, [test, finished]);

  return (
    <section aria-labelledby="ai-status-title">
      <Panel>
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="grid gap-1">
            <h2
              id="ai-status-title"
              ref={heading}
              tabIndex={-1}
              className={headingClass(words.tone)}
            >
              {words.title}
            </h2>
            <p className="text-sm text-muted-foreground">{words.meta}</p>
          </div>
          <Button
            type="button"
            aria-disabled={running || undefined}
            aria-busy={running || undefined}
            onClick={() => void keyTest.press()}
          >
            {running ? "Testing…" : "Test my key"}
          </Button>
        </div>
        <TestAside aside={aside} />
        {test === null ? null : (
          <TestStrip
            test={test}
            open={open}
            onToggle={() => setOpen(value => !value)}
            nameOf={nameOf}
            onEnterKeyAgain={onEnterKeyAgain}
          />
        )}
      </Panel>
      <Announcer message={said} />
    </section>
  );
}
