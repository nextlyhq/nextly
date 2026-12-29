/**
 * The `run:` script of each step in a workflow file, and each job's ceiling.
 *
 * Its own module rather than a helper inside the test that needs it, for the
 * reason `ci-gate.mjs` and `ci-verdict.mjs` are: a derivation a gate depends on
 * is worth testing directly, and a parser living inside the single test that
 * consumes it can only ever be exercised through that test's subject.
 *
 * Parsed as TEXT rather than through a YAML library on purpose: `yaml` appears
 * in this repository only as a pnpm override, so it is reachable by hoisting
 * rather than by declaration, and a resolution that depends on hoisting is not
 * one to build a gate on.
 *
 * ## What a reader like this gets wrong, and why each is silent
 *
 * A gate built on it then passes over exactly the thing it exists to catch.
 *
 * A step boundary is a LIST ITEM, not a `name:` key. `- name: X` and a bare `-`
 * followed by an indented `run:` are both steps, so tracking ownership by name
 * alone records an anonymous step's script against whichever named step came
 * before it. Steps are therefore returned as a LIST, each with the name it has
 * or `null` — dropping the unnamed ones instead would trade crediting the wrong
 * step for not seeing it at all, which a gate scanning for unwrapped commands
 * cannot afford.
 *
 * Two steps may legitimately carry the SAME name — conditional variants of one
 * job usually do, and every job repeats `Install dependencies`. Returning a map
 * keyed by name kept only the last, so a wrapped step could hide an unwrapped
 * one; a LIST cannot, which is why this returns one. A boundary the parser
 * cannot cross beats a check that looks for crossings.
 *
 * A script may be written INLINE (`run: pnpm test`) as well as as a block
 * scalar, and both are ordinary YAML. Reading only `run: |` makes a step with
 * an inline command invisible. A block may be literal (`|`) or folded (`>`),
 * either with a chomping mark, and a step may carry its command on the line
 * that opens it (`- run: …`). A reader that knew only `run: |` read a folded
 * block as the one-character command `>` and dropped a list-item step whole.
 * A block header it cannot place throws, naming the file and line, rather than
 * being guessed at.
 *
 * And `timeout-minutes` is legal on a STEP as well as on a job, so a matcher
 * that ignores indentation records a step's value as its job's ceiling — which
 * reads as a bounded job whose own bound was deleted.
 *
 * @module workflow-run-blocks
 */

/** How far a line is indented, in spaces. */
function indentOf(line) {
  return line.length - line.trimStart().length;
}

/**
 * The lines of one block scalar: everything indented FURTHER than its key.
 *
 * Blank lines are skipped rather than ending the block, because YAML allows
 * them inside a block scalar and a reader that stopped at the first one would
 * silently return a prefix of the script.
 */
function blockBody(lines, from, indent) {
  const body = [];

  for (let i = from; i < lines.length; i += 1) {
    if (lines[i].trim() === "") continue;
    if (indentOf(lines[i]) <= indent) break;
    body.push(lines[i]);
  }

  return body.join("\n");
}

/** The step name a list-item line declares, or null when it names none. */
function stepNameOn(line) {
  const named = /^\s*-\s*name:\s*(.+?)\s*$/.exec(line);
  return named === null ? null : named[1];
}

/**
 * True when a line opens a new step.
 *
 * A list item at the step list's own indentation. Items nested DEEPER belong to
 * the step's own values — a `with:` taking a list, say — and treating one as a
 * boundary would end the step early and orphan its script.
 */
function startsStep(line, stepIndent) {
  if (!/^\s*-(\s|$)/.test(line)) return false;
  return stepIndent === null || indentOf(line) <= stepIndent;
}

/** Move ownership to the step this line opens, named or not. */
function applyBoundary(state, line) {
  if (!startsStep(line, state.stepIndent)) return;
  state.stepIndent = indentOf(line);
  state.owner = stepNameOn(line);
  state.opened = true;
}

/**
 * A `run:` key on a line, alone or as the first key of a list item.
 *
 * `- run: cmd` is a step whose command sits on the line that opens it. A
 * pattern anchored at `run:` never matched that line, so the step was opened
 * with no command and dropped from the answer.
 */
const RUN_KEY = /^(\s*)(-\s+)?run:(.*)$/;

/**
 * A block scalar's header: `|` or `>`, then at most one chomping mark and one
 * indentation number, in either order, then only a comment.
 *
 * A plain YAML value cannot start with `|` or `>`, so a value that does and is
 * not this shape is a header this reader cannot place, not an inline command.
 */
const BLOCK_HEADER = /^([|>])(?:([-+])([1-9])?|([1-9])([-+])?)?\s*(?:#.*)?$/;

/**
 * The lines of a folded block, kept with their blank lines, up to its end.
 *
 * Unlike {@link blockBody}, blank lines are KEPT: in a folded block a blank
 * line is a line break, and dropping it would join two commands into one.
 * Trailing blank lines are left out, as the reader returns no line breaks at
 * the end of a script.
 */
function foldedLines(lines, from, indent) {
  const kept = [];

  for (let i = from; i < lines.length; i += 1) {
    if (lines[i].trim() !== "" && indentOf(lines[i]) <= indent) break;
    kept.push(lines[i]);
  }
  while (kept.length > 0 && kept[kept.length - 1].trim() === "") kept.pop();

  return kept;
}

/**
 * A folded block (`>`) as YAML folds it.
 *
 * Lines at the block's own indentation are joined by one space, a blank line
 * between them is a line break, and a MORE-indented line keeps the line breaks
 * on both sides of it and its extra spaces. The block's indentation is the
 * header's number, counted from the key, or else its first line's.
 *
 * Returned without its indentation, unlike a literal block, which keeps its
 * lines as written for the callers that already read it that way: a folded
 * block's lines are not the script's lines, so there is no indentation of
 * them left to keep.
 */
function foldedBody(lines, from, indent, explicit) {
  const kept = foldedLines(lines, from, indent);
  const first = kept.find(line => line.trim() !== "");
  if (first === undefined) return "";
  const content = explicit === undefined ? indentOf(first) : indent + explicit;

  let folded = "";
  const fold = { blanks: 0, read: false, deeper: false };

  for (const raw of kept) {
    if (raw.trim() === "") {
      fold.blanks += 1;
      continue;
    }
    const line = raw.slice(content);
    const deeper = /^\s/.test(line);
    folded += foldSeparator(fold, deeper) + line;
    fold.deeper = deeper;
    fold.read = true;
    fold.blanks = 0;
  }

  return folded;
}

/**
 * What YAML puts between a folded block's previous line and this one.
 *
 * A space only between two lines at the block's own indentation with nothing
 * between them. A blank line becomes a line break there, and a MORE-indented
 * line, or the line after one, keeps its own line break as well.
 */
function foldSeparator(fold, deeper) {
  if (deeper) return "\n".repeat(fold.read ? fold.blanks + 1 : fold.blanks);
  if (fold.deeper) return "\n".repeat(fold.blanks + 1);
  if (fold.blanks > 0) return "\n".repeat(fold.blanks);
  return fold.read ? " " : "";
}

/**
 * The block a header opens, read the way its mark says.
 *
 * Throws, naming the file, the line and the header, on one this reader cannot
 * place. Reading it as an inline command or as nothing would drop the step's
 * real command without a word, and a gate would pass over what it hides.
 */
function blockScript(lines, index, indent, header, source) {
  const parsed = BLOCK_HEADER.exec(header);
  if (parsed === null) {
    throw new Error(
      `${source}:${String(index + 1)}: \`run: ${header}\` is a block header this reader cannot read`
    );
  }
  if (parsed[1] === "|") return blockBody(lines, index + 1, indent);
  const number = parsed[3] ?? parsed[4];
  return foldedBody(
    lines,
    index + 1,
    indent,
    number === undefined ? undefined : Number(number)
  );
}

/**
 * The script a `run:` line carries: the inline command, or the block below it.
 *
 * Returns null when the line opens no script at all. Every YAML form is read —
 * inline, literal and folded blocks with any chomping mark, and a step written
 * as a list item — because each is ordinary YAML, and a form the reader skipped
 * would be a step a gate cannot see. The block's end is measured from the
 * column of `run` itself, which a list item's `- ` moves right.
 */
function runScript(lines, index, source) {
  const run = RUN_KEY.exec(lines[index]);
  if (run === null) return null;
  const value = run[3].trim();
  if (value === "") return null;
  const indent = run[1].length + (run[2] ?? "").length;
  if (value.startsWith("|") || value.startsWith(">")) {
    return blockScript(lines, index, indent, value, source);
  }
  return value;
}

/** Record a script against the step that owns it. */
function recordRun(state, script) {
  if (!state.opened) return;
  state.steps.push({ name: state.owner, block: script });
}

/** One line's effect: it may open a step, and it may open that step's script. */
function readStepLine(state, lines, index) {
  applyBoundary(state, lines[index]);
  const script = runScript(lines, index, state.source);
  if (script !== null) recordRun(state, script);
}

/**
 * Every step's own script, in file order, plus the names seen more than once.
 *
 * A step's OWN script — never the text running to the next step. A chunk
 * bounded by the following `- name:` would include the comment block that
 * introduces the NEXT step, and workflow comments here quote commands verbatim,
 * so a comment about step N+1 would certify step N. The bound is the block
 * scalar's indentation instead, which ends where `env:` or the next step's
 * comments begin.
 *
 * Throws on a `run:` block header it cannot read, naming `source` and the
 * line, rather than returning the file's steps without that one.
 *
 * @param {string} text the workflow file's contents
 * @param {string} [source] the file's path, for the error a header it cannot
 *   read throws
 * @returns {{name: string|null, block: string}[]} every step's script, in order
 */
export function workflowSteps(text, source = "workflow") {
  const lines = text.split("\n");
  const state = {
    steps: [],
    owner: null,
    stepIndent: null,
    opened: false,
    source,
  };

  for (let i = 0; i < lines.length; i += 1) readStepLine(state, lines, i);

  return state.steps;
}

/**
 * The job a line opens, or null.
 *
 * ONE recogniser, used by both readers below. Two of them agreed on the day
 * they were written and would drift the first time either learned about another
 * key shape — and the drift is invisible, because one supplies the population
 * of jobs to check and the other supplies the ceilings, so a job could fall out
 * of exactly one of them.
 */
function jobKeyOn(line) {
  const job = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
  return job === null ? null : job[1];
}

/**
 * A JOB's own ceiling on this line, or null.
 *
 * Four spaces exactly. `timeout-minutes` is legal on a step too, at a deeper
 * indentation, and an indentation-agnostic matcher records that step's value
 * against the job — so a job whose own ceiling was deleted reads as bounded by
 * one of its steps.
 */
function jobTimeoutOn(line) {
  const found = /^ {4}timeout-minutes:\s*(\d+)\s*$/.exec(line);
  return found === null ? null : Number(found[1]);
}

/**
 * Walk `jobs:`, handing each line to a visitor once inside it, with the line's
 * index in the file and the file's lines for a visitor that reads ahead.
 */
function walkJobs(text, visit) {
  let job = null;
  let inJobs = false;
  const lines = text.split("\n");

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!inJobs) {
      inJobs = line.trimEnd() === "jobs:";
      continue;
    }
    job = jobKeyOn(line) ?? job;
    visit(job, line, index, lines);
  }
}

/**
 * Every job the workflow declares, in file order.
 *
 * The population a caller needs before judging ceilings. Asking only
 * {@link jobTimeouts} answers about the jobs that HAVE one, so a job whose
 * ceiling was deleted is absent from the answer rather than reported — which
 * reads as nothing to check.
 *
 * @param {string} text the workflow file's contents
 * @returns {string[]} job ids
 */
export function jobIds(text) {
  const ids = [];
  walkJobs(text, (job, line) => {
    if (jobKeyOn(line) !== null) ids.push(job);
  });
  return ids;
}

/**
 * The jobs whose block mentions a given string, in file order.
 *
 * For a check that applies only to jobs doing a particular kind of work. A
 * ceiling floor derived from a step budget is owed by the jobs that RUN that
 * budgeted step, and a job that only asks a question of the API is not one of
 * them; holding it to an hour's ceiling would let a hung request keep a runner
 * for an hour. Read from the same walk as {@link jobIds}, so the two cannot
 * disagree about where a job begins.
 *
 * @param {string} text the workflow file's contents
 * @param {string} needle what the job's block must contain
 * @returns {string[]} the ids of jobs whose block contains it
 */
export function jobsMentioning(text, needle) {
  const mentioning = new Set();
  walkJobs(text, (job, line) => {
    if (job !== null && line.includes(needle)) mentioning.add(job);
  });
  return [...mentioning];
}

/**
 * Each job's own `timeout-minutes`, keyed by job id.
 *
 * Per JOB rather than as one list of the numbers in the file. A caller checking
 * that every ceiling clears some floor is satisfied by a list that is merely
 * non-empty, so a job whose ceiling was DELETED passes on its siblings' values
 * while having none of its own — the job then keeps whatever GitHub's six-hour
 * default gives it, which is the unbounded state a ceiling exists to remove.
 *
 * @param {string} text the workflow file's contents
 * @returns {Map<string, number>} job id to its ceiling in minutes
 */
export function jobTimeouts(text) {
  const timeouts = new Map();
  walkJobs(text, (job, line) => {
    const minutes = jobTimeoutOn(line);
    if (minutes !== null && job !== null) timeouts.set(job, minutes);
  });
  return timeouts;
}

/**
 * Each job's steps, keyed by job id, in file order.
 *
 * The same step reading as {@link workflowSteps}, started afresh at each job,
 * so a step is credited to the job it sits in. A check over one job's steps,
 * or over the jobs a gate needs, reads them here rather than splitting the
 * file again, which would be a second idea of where a job begins. A job with
 * no `run:` step is present with an empty list, not absent.
 *
 * @param {string} text the workflow file's contents
 * @param {string} [source] the file's path, for the error a header it cannot
 *   read throws
 * @returns {Map<string, {name: string|null, block: string}[]>} job id to its
 *   steps' scripts
 */
export function jobSteps(text, source = "workflow") {
  const byJob = new Map();
  let state = null;
  walkJobs(text, (job, line, index, lines) => {
    if (jobKeyOn(line) !== null) {
      state = {
        steps: [],
        owner: null,
        stepIndent: null,
        opened: false,
        source,
      };
      byJob.set(job, state.steps);
      return;
    }
    if (state !== null) readStepLine(state, lines, index);
  });
  return byJob;
}

/** A job's own `needs:` key on this line, and what follows it on the line. */
function needsOn(line) {
  const found = /^ {4}needs:(.*)$/.exec(line);
  return found === null ? null : found[1].replace(/\s+#.*$/, "").trim();
}

/**
 * The jobs a job needs, as its `needs:` names them, or an empty list when it
 * has none.
 *
 * All three ways YAML writes the key are read: one job inline
 * (`needs: build`), a flow list (`needs: [a, b]`) and a block list of
 * `- name` items below it. Four spaces exactly, for the reason
 * {@link jobTimeouts} reads its key at four: a deeper `needs:` is not the
 * job's.
 *
 * @param {string} text the workflow file's contents
 * @param {string} jobId the job whose `needs` to read
 * @returns {string[]} the ids it needs, in the order written
 */
export function jobNeeds(text, jobId) {
  const needed = [];
  walkJobs(text, (job, line, index, lines) => {
    if (job !== jobId) return;
    const value = needsOn(line);
    if (value === null) return;
    if (value.startsWith("[")) {
      needed.push(
        ...value
          .replace(/^\[|\]$/g, "")
          .split(",")
          .map(name => name.trim())
          .filter(Boolean)
      );
      return;
    }
    if (value !== "") {
      needed.push(value);
      return;
    }
    for (let i = index + 1; i < lines.length; i += 1) {
      if (lines[i].trim() === "" || lines[i].trim().startsWith("#")) continue;
      const item = /^ {6,}-\s+([A-Za-z0-9_-]+)\s*(?:#.*)?$/.exec(lines[i]);
      if (item === null) break;
      needed.push(item[1]);
    }
  });
  return needed;
}
