/**
 * What the person the command line acts as may do, asked as the admin asks it.
 *
 * A collection's or a Single's action goes through the one access gate a request's does
 * (`collectionGateVerdict`, `singleGateVerdict`): super-admin authority, the collections closed
 * to it, the person's stored permissions, then the code-defined `access` rule the configuration
 * declares for it, read from the command's own database. A rule is told what a start of the
 * configuration would tell it (`withRuleContextOf`), and the languages the command writes. A rule
 * that answers with a filter allows only the entries it matches, which a command cannot narrow
 * its work to, so a command treats that answer as a refusal, as the gate refuses any asker that
 * cannot apply one. The one exception is a read of a collection whose need says so
 * (`someEntries`): every read of that work goes through a handle checked as the person, which
 * applies the filter, so the filter means yes, for the entries it matches. Never a write: one under
 * a filter names no entry here, so a yes would let the person act past the filter.
 *
 * A system permission (`delete-media`) has no code rule, and is asked as stored, with the
 * super-admin bypass (`hasPermission` on the command's connection and its dialect).
 *
 * Every permission is spelled as stored (`update-posts`), by `permissionSlug`.
 *
 * @module cli/local-owner/permitted
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  declareClosedToSuperAdmin,
  useStoredClosedMarks,
} from "../../auth/access/closed-to-super-admin";
import type { AccessTarget } from "../../auth/access/decide";
import {
  collectionGateVerdict,
  singleGateVerdict,
} from "../../auth/access/gate-adapters";
import {
  everyLanguage,
  registeredWriteAsNamedLanguagesFor,
  withRuleLanguage,
} from "../../auth/access/rule-language";
import { RBACAccessControlService } from "../../domains/auth/services/rbac-access-control-service";
import { readStoredClosedMarks } from "../../domains/meta/closed-to-super-admin-marks";
import { MetaService } from "../../domains/meta/services/meta-service";
import {
  codeDefinedAccessTargets,
  withRuleContextOf,
  type RuleContextConfig,
} from "../../init/code-rule-context";
import { permissionSlug } from "../../schemas/_zod/rbac";
import type { AccessOperation } from "../../services/access/types";
import { hasPermission } from "../../services/lib/permissions";
import type { Logger } from "../../services/shared";

import type { CommandNeed } from "./command-needs";
import type { ResolvedPerson } from "./person";

/** A need not met: its permission, or the permissions any one of which would meet it. */
export type UnmetNeed = string | readonly string[];

/** A collection or a Single, as a need names it. */
export type EntityRef = { kind: "collection" | "single"; slug: string };

/** The code-defined access rules the configuration declares, as the gate reads them. */
interface EntityRules {
  getRegisteredTarget(slug: string): AccessTarget | undefined;
}

/**
 * The configuration's code rules, registered as a start registers them: the access-control
 * service's own registration, so a collection and a Single of one slug resolve as they do there.
 */
function entityRulesOf(config: RuleContextConfig): EntityRules {
  const rules = new RBACAccessControlService();
  for (const target of codeDefinedAccessTargets(config)) {
    if (target.kind === "collection") {
      rules.registerCollectionAccess(target.slug, target.access);
    } else {
      rules.registerSingleAccess(target.slug, target.access);
    }
  }
  return rules;
}

/** An entity's key in a permitted set: its kind and slug, since the two kinds may share a slug. */
export function entityKey(entity: EntityRef): string {
  return `${entity.kind}:${entity.slug}`;
}

/** The stored marks' reads report nothing to a command's output. */
const QUIET: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

/**
 * Runs `work` with the gate told what a start of `config` would tell it: the collections it closes
 * to super-admin, with the marks set in the admin read from `adapter`'s database, and the site's
 * languages for a rule.
 */
export function withAccessContext<T>(
  adapter: DrizzleAdapter,
  config: RuleContextConfig,
  work: () => Promise<T>
): Promise<T> {
  declareClosedToSuperAdmin(config.collections ?? []);
  useStoredClosedMarks(executor =>
    readStoredClosedMarks(new MetaService(adapter, QUIET), executor)
  );
  return withRuleContextOf(adapter, config, work);
}

/**
 * Whether `person` may take `action` (any the entity's gate judges) on `entity`, as that gate
 * judges it, its rules told
 * `languages` (one language a command writes, kept under its own name: a restore writes archived
 * values under the language they were archived in, so one the site no longer configures is
 * judged as every language, never as the default it would resolve to), or every language where
 * it names none. With `asksSomeEntries`, a collection's read rule that answers with a filter
 * allows the read (`CommandNeed`'s `someEntries`).
 */
async function mayAct(
  adapter: DrizzleAdapter,
  person: Pick<ResolvedPerson, "userId">,
  action: AccessOperation,
  entity: EntityRef,
  rules: EntityRules,
  languages?: string | readonly string[],
  asksSomeEntries?: boolean
): Promise<boolean> {
  const db = adapter.getDrizzle();
  const { dialect } = adapter.getCapabilities();
  const user = { id: person.userId };
  const language =
    languages === undefined
      ? everyLanguage()
      : typeof languages === "string"
        ? registeredWriteAsNamedLanguagesFor(languages)
        : // The exact languages the command will write, as they are stored: a rule is told
          // each of them, a language the site no longer configures included.
          {
            ...(languages.length === 1 ? { locale: languages[0] } : {}),
            locales: [...languages],
          };
  const verdict = await withRuleLanguage(language, () =>
    entity.kind === "collection"
      ? collectionGateVerdict({
          slug: entity.slug,
          action,
          user,
          principal: null,
          executor: db,
          rules,
          asksSomeEntries,
          // Read from the command's own database, with its dialect's tables.
          permissionWithoutService: () =>
            hasPermission(person.userId, action, entity.slug, db, dialect),
        })
      : singleGateVerdict({
          slug: entity.slug,
          action,
          user,
          principal: null,
          executor: db,
          rules,
        })
  );
  return verdict.allowed;
}

/**
 * The needs `person` does not meet, each spelled as stored, in the order given; none when they
 * meet every one. `config` is the configuration the command loaded.
 */
export function unmetNeeds(
  adapter: DrizzleAdapter,
  person: Pick<ResolvedPerson, "userId">,
  needs: readonly CommandNeed[],
  config: RuleContextConfig
): Promise<UnmetNeed[]> {
  const rules = entityRulesOf(config);
  return withAccessContext(adapter, config, async () => {
    const unmet: UnmetNeed[] = [];
    const named = new Set<string>();
    for (const need of needs) {
      const met =
        need.kind === "system"
          ? await holdsAnyOf(adapter, person, need.anyOf)
          : await mayAct(
              adapter,
              person,
              need.action,
              need.entity,
              rules,
              need.languages,
              need.someEntries
            );
      const slugs =
        need.kind === "system"
          ? [
              ...new Set(
                need.anyOf.map(p => permissionSlug(p.action, p.resource))
              ),
            ]
          : [permissionSlug(need.action, need.entity.slug)];
      const key = slugs.join("|");
      if (met || named.has(key)) continue;
      named.add(key);
      unmet.push(slugs.length === 1 ? (slugs[0] ?? "") : slugs);
    }
    return unmet;
  });
}

/**
 * Whether `person` may take `action`, a write, on some entries of `collection`, which its own rule
 * names by a filter: for the words of a refusal alone. It allows nothing, since a write under a
 * filter names no entry here.
 */
export function mayOnSomeEntries(
  adapter: DrizzleAdapter,
  person: Pick<ResolvedPerson, "userId">,
  action: AccessOperation,
  collection: string,
  config: RuleContextConfig
): Promise<boolean> {
  return withAccessContext(adapter, config, () =>
    mayAct(
      adapter,
      person,
      action,
      { kind: "collection", slug: collection },
      entityRulesOf(config),
      undefined,
      true
    )
  );
}

/** Whether `person` holds any one of `grants`, each asked as stored, with the super-admin bypass. */
async function holdsAnyOf(
  adapter: DrizzleAdapter,
  person: Pick<ResolvedPerson, "userId">,
  grants: readonly { action: string; resource: string }[]
): Promise<boolean> {
  for (const grant of grants) {
    if (
      await hasPermission(
        person.userId,
        grant.action,
        grant.resource,
        adapter.getDrizzle(),
        adapter.getCapabilities().dialect
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The entities of `entities` on which `person` may take `action`, by `entityKey`, in every
 * language.
 * `config` is the configuration the command loaded.
 */
export function permittedEntities(
  adapter: DrizzleAdapter,
  person: Pick<ResolvedPerson, "userId">,
  action: "read" | "update",
  entities: readonly EntityRef[],
  config: RuleContextConfig
): Promise<Set<string>> {
  const rules = entityRulesOf(config);
  return withAccessContext(adapter, config, async () => {
    // Asked once per entity, however many of its parts are handed in: a refusal is remembered as
    // an allowance is.
    const asked = new Set<string>();
    const permitted = new Set<string>();
    for (const entity of entities) {
      const key = entityKey(entity);
      if (asked.has(key)) continue;
      asked.add(key);
      if (await mayAct(adapter, person, action, entity, rules)) {
        permitted.add(key);
      }
    }
    return permitted;
  });
}
