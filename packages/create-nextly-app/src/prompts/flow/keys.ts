/**
 * The keys for Continue, Back and Skip to review, and whether Back is shown
 * on the first question. Kept in one place so that changing a key or the
 * first-question rule is a change here alone: the footer, the key handling
 * and the tests all follow it. Esc is Back, never cancel; Ctrl+C cancels.
 */

/** A key as Node's readline reports it. */
export interface FlowKey {
  /** readline's key name (`return`, `tab`, ...). */
  name: string;
  shift: boolean;
  /** How the footer names it. */
  label: string;
}

export const FLOW_KEYS: {
  continue: FlowKey;
  back: FlowKey;
  skip: FlowKey;
} = {
  continue: { name: "return", shift: false, label: "enter" },
  back: { name: "escape", shift: false, label: "esc" },
  skip: { name: "tab", shift: false, label: "tab" },
};

/**
 * Whether the first question shown offers Back. It has nowhere to go back
 * to, so it is left off the footer rather than shown unusable, and its key
 * does nothing there: it never cancels.
 */
export const BACK_ON_FIRST_QUESTION: boolean = false;

/** Which flow action a key press means, if any. */
export function flowActionOf(key: {
  name?: string;
  shift?: boolean;
}): "back" | "skip" | undefined {
  const is = (k: FlowKey) =>
    key.name === k.name && Boolean(key.shift) === k.shift;
  if (is(FLOW_KEYS.back)) return "back";
  if (is(FLOW_KEYS.skip)) return "skip";
  return undefined;
}
