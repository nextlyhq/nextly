/**
 * The rule a list of People is kept to, wherever it comes from: the SEO
 * settings Single refuses a stored list by it, structured data reads a stored
 * one through it, the plugin's options are checked by it when the plugin is
 * created, and the People tab explains a problem by it as a person types.
 * Plain functions over plain values, with no server code, so the admin's
 * client bundle shares them.
 *
 * @module settings/people-stored
 */
import { isRecord } from "../plain-values";
import type {
  StructuredDataCredential,
  StructuredDataEmployer,
  StructuredDataPerson,
} from "../structured-data/rules";

import { webAddressProblem } from "./brand-details";

/** The facts one person may hold, and nothing else. */
const FACTS = [
  "name",
  "otherNames",
  "url",
  "id",
  "type",
  "jobTitle",
  "description",
  "image",
  "sameAs",
  "knowsAbout",
  "worksFor",
  "nationality",
  "awards",
  "credentials",
  "founder",
] as const;

/** Text with something in it. */
const filled = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

/** Why `value` is not an address on the site (`/about`) or a whole one. */
function pageAddressProblem(value: string): string | null {
  return /^\/(?!\/)\S*$/.test(value.trim())
    ? null
    : webAddressProblem(value.trim()) === null
      ? null
      : "must be an address from the site's root, such as /about, or a whole one starting with https://";
}

/** A whole address, starting with https://. */
const wholeAddress = (value: unknown): boolean =>
  typeof value === "string" && webAddressProblem(value.trim()) === null;

/** Text, or why a fact named `name` is not. */
const textProblem = (name: string, value: unknown): string | null =>
  typeof value === "string" ? null : `${name} must be text`;

/** How each fact that is not plain text, or a list of names, is checked. */
const FACT_CHECKS: Partial<
  Record<
    (typeof FACTS)[number],
    (value: unknown, name: string) => string | null
  >
> = {
  name: value => (filled(value) ? null : "needs a name"),
  type: value =>
    value === "person" || value === "organization"
      ? null
      : "must be a person or an organization",
  founder: value =>
    typeof value === "boolean" ? null : "must be true or false",
  url: (value, name) => pageProblem(name, value),
  image: (value, name) => pageProblem(name, value),
  id: value =>
    wholeAddress(value)
      ? null
      : "id must be a whole address, starting with https://",
  sameAs: value =>
    Array.isArray(value) && value.every(wholeAddress)
      ? null
      : "profiles must each be a whole address, starting with https://",
  worksFor: value =>
    organizationProblem(value, "the organization they work for"),
  jobTitle: (value, name) => textProblem(name, value),
  description: (value, name) => textProblem(name, value),
  nationality: (value, name) => textProblem(name, value),
  credentials: value => credentialsProblem(value),
};

/** An address on the site or a whole one, or why a fact is not. */
function pageProblem(name: string, value: unknown): string | null {
  return typeof value === "string"
    ? pageAddressProblem(value)
    : `${name} must be text`;
}

/** A list of names, or why a fact named `name` is not. */
const namesProblem = (name: string, value: unknown): string | null =>
  Array.isArray(value) && value.every(filled)
    ? null
    : `${name} must be a list of names`;

/** Why the fact `name` of one person is not one; null when it is. */
function factProblem(name: string, value: unknown): string | null {
  const check = FACT_CHECKS[name as (typeof FACTS)[number]];
  return check === undefined ? namesProblem(name, value) : check(value, name);
}

/** Why `value`, a whole address, is not one, as `what` is named. */
const wholeAddressProblem = (what: string, value: unknown): string | null =>
  wholeAddress(value)
    ? null
    : `${what} must have a whole address, starting with https://`;

/**
 * Why a stored organisation, such as the one a person works for, is not one:
 * a name, and a whole address if any. `what` names it in the sentence.
 */
function organizationProblem(value: unknown, what: string): string | null {
  if (!isRecord(value) || !filled(value.name)) return `${what} needs a name`;
  for (const [name, fact] of Object.entries(value)) {
    if (name === "name") continue;
    if (name !== "url") return `${what} has no ${name}`;
    const problem = wholeAddressProblem(what, fact);
    if (problem !== null) return problem;
  }
  return null;
}

/** Why one fact of the stored credential `named` is not one; null when it is. */
function credentialFactProblem(
  named: string,
  name: string,
  value: unknown
): string | null {
  const what = `the credential ${named}`;
  if (name === "url") return wholeAddressProblem(what, value);
  if (name === "credentialCategory") {
    return typeof value === "string"
      ? null
      : `${what}: its category must be text`;
  }
  if (name === "recognizedBy") {
    return organizationProblem(
      value,
      `the organization that recognizes ${named}`
    );
  }
  return `${what} has no ${name}`;
}

/**
 * Why a stored list of credentials is not one: each a name, with a whole
 * address, a category and the organisation that recognises it if any.
 */
function credentialsProblem(value: unknown): string | null {
  if (!Array.isArray(value)) return "credentials must be a list";
  for (const credential of value) {
    if (!isRecord(credential) || !filled(credential.name)) {
      return "each credential needs a name";
    }
    const named = credential.name.trim();
    for (const [name, fact] of Object.entries(credential)) {
      if (name === "name" || fact === undefined) continue;
      const problem = credentialFactProblem(named, name, fact);
      if (problem !== null) return problem;
    }
  }
  return null;
}

/** Why one person is not one, naming them; null when they are. */
function personProblem(person: unknown, at: number): string | null {
  if (!isRecord(person)) return `Person ${at + 1} must be kept as named facts.`;
  const who = filled(person.name) ? person.name.trim() : `Person ${at + 1}`;
  for (const [name, value] of Object.entries(person)) {
    if (!(FACTS as readonly string[]).includes(name)) {
      return `${who} has no fact called ${name}.`;
    }
    // A fact left out is as good as none.
    if (value === undefined) continue;
    const problem = factProblem(name, value);
    if (problem !== null) return `${who}: ${problem}.`;
  }
  return filled(person.name) ? null : `${who} needs a name.`;
}

/**
 * Why `value` is not a list of people, each with a name and only the facts a
 * person has, in one sentence naming the person; null when it is one.
 * Nothing stored is none.
 */
export function peopleProblem(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return "People must be a list.";
  for (const [at, person] of value.entries()) {
    const problem = personProblem(person, at);
    if (problem !== null) return problem;
  }
  return null;
}

/** A list of texts, each trimmed, the blank ones left out. */
const textsOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : []).filter(filled).map(each => each.trim());

/** `{ [key]: value }` where the value is set, and nothing where it is not. */
const defined = <K extends string, V>(
  key: K,
  value: V | undefined
): Partial<Record<K, V>> =>
  value === undefined ? {} : ({ [key]: value } as Partial<Record<K, V>>);

/** A text fact, trimmed, where it is not blank. */
const textIn = (value: unknown): string | undefined =>
  filled(value) ? value.trim() : undefined;

/** A list fact, trimmed, where anything is left in it. */
const listIn = (value: unknown): string[] | undefined => {
  const list = textsOf(value);
  return list.length > 0 ? list : undefined;
};

/** A stored organisation, trimmed, where it has a name. */
function organizationIn(value: unknown): StructuredDataEmployer | undefined {
  const organization = isRecord(value) ? value : undefined;
  const name = textIn(organization?.name);
  return name === undefined
    ? undefined
    : { name, ...defined("url", textIn(organization?.url)) };
}

/** A stored list of credentials, each fact trimmed, where any is left. */
function credentialsIn(value: unknown): StructuredDataCredential[] | undefined {
  const credentials = (Array.isArray(value) ? value : []).flatMap(
    (credential: unknown) => {
      if (!isRecord(credential)) return [];
      const name = textIn(credential.name);
      return name === undefined
        ? []
        : [
            {
              name,
              ...defined("url", textIn(credential.url)),
              ...defined(
                "credentialCategory",
                textIn(credential.credentialCategory)
              ),
              ...defined(
                "recognizedBy",
                organizationIn(credential.recognizedBy)
              ),
            },
          ];
    }
  );
  return credentials.length > 0 ? credentials : undefined;
}

/** One stored person, each fact trimmed and blanks left out. */
function personOf(person: Record<string, unknown>): StructuredDataPerson {
  return {
    name: String(person.name).trim(),
    ...defined("otherNames", listIn(person.otherNames)),
    ...defined("url", textIn(person.url)),
    ...defined("id", textIn(person.id)),
    ...defined(
      "type",
      person.type === "organization" ? ("organization" as const) : undefined
    ),
    ...defined("jobTitle", textIn(person.jobTitle)),
    ...defined("description", textIn(person.description)),
    ...defined("image", textIn(person.image)),
    ...defined("sameAs", listIn(person.sameAs)),
    ...defined("knowsAbout", listIn(person.knowsAbout)),
    ...defined("worksFor", organizationIn(person.worksFor)),
    ...defined("nationality", textIn(person.nationality)),
    ...defined("awards", listIn(person.awards)),
    ...defined("credentials", credentialsIn(person.credentials)),
    ...defined("founder", person.founder === true ? true : undefined),
  };
}

/**
 * A list of people as structured data reads it, each fact trimmed and the
 * blank ones left out; nothing where `value` fails the rule above, such as a
 * value edited past the settings' check, which is read as absent rather than
 * half-trusted.
 */
export function storedPeopleOf(
  value: unknown
): StructuredDataPerson[] | undefined {
  if (!Array.isArray(value) || peopleProblem(value) !== null) return undefined;
  return value.filter(isRecord).map(personOf);
}
