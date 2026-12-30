/**
 * What an agent is told each review tool does, in one place for both doors that serve one: the
 * endpoint's own tools and the adapter's table. What holds at one door alone (which inputs it
 * pages by, which other tools it serves) is said beside these, where that door's tool is.
 *
 * Outside the engine, which only the adapter's door loads: the endpoint reads these alone.
 *
 * @module review-texts
 * @experimental
 */

export const GET_WORKFLOW_TEXT =
  "The review workflow attached to a collection or a Single: its stages, in order, and the steps between them (each with its kind: submit, approve, request-changes or move). Name exactly one of `collection` and `single`.";

export const GET_REVIEW_STATE_TEXT =
  "Where a document stands in review, part by part (a language, or null for the part every language shares): its stage, whether it may be published, who it waits for, its last move, and each step out of its stage with whether you may take it.";

export const LIST_WAITING_TEXT =
  "The parts of documents waiting for you: assigned to you, in a stage whose step you may take. A page at a time; read each document with `get_review_state` before acting on it.";
