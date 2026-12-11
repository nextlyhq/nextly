/**
 * Known key shapes in content text.
 *
 * Labels say which columns hold credentials, but a person can still paste a
 * live key into a rich-text field, and that field is labelled content, so it
 * leaves in every export. Before an export or a push, its writer runs the
 * text it is about to write through `findKeyShapes` and lists each match in
 * the plan, so the person removes it or confirms it is not a key.
 *
 * Only shapes that are unambiguous on their own are matched: a live payment
 * key, a chat service's incoming-webhook address or token, a cloud access key
 * id, and a database address that carries a password. A match never reports
 * the value itself, only its kind, where it is and a masked start, so the
 * plan that lists it does not become one more copy of the key.
 *
 * @module domains/data/secrets/key-shapes
 */

/** What kind of key a match looks like. */
export type KeyShapeKind =
  | "payment-live-key"
  | "chat-webhook-address"
  | "chat-token"
  | "cloud-access-key"
  | "database-address-with-password";

export interface KeyShapeMatch {
  readonly kind: KeyShapeKind;
  /** Where the match starts in the text, in UTF-16 code units. */
  readonly start: number;
  /** Where it ends, exclusive. */
  readonly end: number;
  /** The first few characters and an ellipsis, never the whole value. */
  readonly masked: string;
}

interface Shape {
  readonly kind: KeyShapeKind;
  readonly pattern: RegExp;
  /** Further check on a match, for shapes a pattern alone over-matches. */
  readonly accept?: (match: RegExpExecArray) => boolean;
  /** How many leading characters the masked form keeps. */
  readonly keep: number;
}

/**
 * A password that is plainly a placeholder: docs and sample configs write
 * these, and listing every one would bury the real finds.
 */
const PLACEHOLDER_PASSWORD =
  /^(?:password|pass|passwd|secret|changeme|example|xxx+|\*+|<[^>]*>|\$\{[^}]*\}|\{\{[^}]*\}\}|\[[^\]]*\])$/i;

const SHAPES: readonly Shape[] = [
  {
    kind: "payment-live-key",
    // Live secret and restricted keys. Test keys (`sk_test_`) and publishable
    // keys (`pk_live_`) are meant to be shared, so they are not matched.
    pattern: /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b/g,
    keep: 8,
  },
  {
    kind: "chat-webhook-address",
    pattern:
      /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]{20,}/g,
    keep: 30,
  },
  {
    kind: "chat-webhook-address",
    pattern:
      /https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,}\/[A-Za-z0-9_-]{20,}/g,
    keep: 34,
  },
  {
    kind: "chat-token",
    pattern: /\bxox[abprs]-[0-9A-Za-z-]{20,}\b/g,
    keep: 5,
  },
  {
    kind: "cloud-access-key",
    // An access key id: four-letter prefix and sixteen upper-case letters or
    // digits. The documented example id is excluded.
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    accept: match => !match[0].endsWith("EXAMPLE"),
    keep: 4,
  },
  {
    kind: "database-address-with-password",
    pattern:
      // The host, port, database and options run to the next space or quote,
      // short of a sentence's closing punctuation.
      /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?):\/\/([^\s:/@]+):([^\s@/]+)@[^\s"'<>]*[^\s"'<>.,;:!?)]/gi,
    accept: match => {
      const password = decodeOrKeep(match[2] ?? "");
      return password.length > 0 && !PLACEHOLDER_PASSWORD.test(password);
    },
    keep: 0,
  },
];

function decodeOrKeep(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function mask(value: string, keep: number, kind: KeyShapeKind): string {
  if (kind === "database-address-with-password") {
    // Keep the scheme and the user so the person can find it, never the
    // password or the host.
    const scheme = value.slice(0, value.indexOf("://") + 3);
    const rest = value.slice(scheme.length);
    const user = rest.slice(0, rest.indexOf(":"));
    return `${scheme}${user}:…`;
  }
  return `${value.slice(0, keep)}…`;
}

/**
 * Every known key shape in the text, in order of where it starts. A text with
 * no match gives an empty list.
 */
export function findKeyShapes(text: string): KeyShapeMatch[] {
  const found: KeyShapeMatch[] = [];
  for (const shape of SHAPES) {
    shape.pattern.lastIndex = 0;
    for (
      let match = shape.pattern.exec(text);
      match !== null;
      match = shape.pattern.exec(text)
    ) {
      if (shape.accept !== undefined && !shape.accept(match)) continue;
      found.push({
        kind: shape.kind,
        start: match.index,
        end: match.index + match[0].length,
        masked: mask(match[0], shape.keep, shape.kind),
      });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}
