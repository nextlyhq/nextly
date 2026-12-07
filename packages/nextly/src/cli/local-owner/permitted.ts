/**
 * What the person the command line acts as may do, asked as the admin asks it.
 *
 * A collection's or a Single's action goes through the one access gate a request's does
 * (`collectionGateVerdict`, `singleGateVerdict`): super-admin authority, the person's stored
 * permissions, then the code-defined `access` rule the configuration declares for it, read from
 * the command's own database. A rule that answers with a filter allows only the entries it
 * matches, which a command cannot narrow its work to, so a command treats that answer as a
 * refusal, as the gate refuses any asker that cannot apply one.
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

import type { AccessTarget } from "../../auth/access/decide";
import {
  collectionGateVerdict,
  singleGateVerdict,
} from "../../auth/access/gate-adapters";
import { permissionSlug } from "../../schemas/_zod/rbac";
import { hasPermission } from "../../services/lib/permissions";

import type { CommandNeed } from "./command-needs";
import type { ResolvedPerson } from "./person";

/** A collection or a Single, as a need names it. */
export type EntityRef = { kind: "collection" | "single"; slug: string };

/** The code-defined access rules the configuration declares, as the gate reads them. */
export interface EntityRules {
  getRegisteredTarget(slug: string): AccessTarget | undefined;
}

/** What the configuration declares of a collection or a Single: its slug and its rules. */
interface DeclaredEntity {
  slug: string;
  access?: AccessTarget["access"];
}

/**
 * The rules `config` declares, for the gate: each collection's and Single's `access`, collections
 * first, as the access-control service registers them at boot.
 */
export function entityRulesOf(config: {
  collections?: readonly DeclaredEntity[];
  singles?: readonly DeclaredEntity[];
}): EntityRules {
  const targets = new Map<string, AccessTarget>();
  for (const single of config.singles ?? []) {
    if (single.access) {
      targets.set(single.slug, {
        kind: "single",
        slug: single.slug,
        access: single.access,
      });
    }
  }
  for (const collection of config.collections ?? []) {
    if (collection.access) {
      targets.set(collection.slug, {
        kind: "collection",
        slug: collection.slug,
        access: collection.access,
      });
    }
  }
  return { getRegisteredTarget: slug => targets.get(slug) };
}

/** Whether `person` may take `action` on `entity`, as the entity's gate judges it. */
async function mayAct(
  adapter: DrizzleAdapter,
  person: Pick<ResolvedPerson, "userId">,
  action: "read" | "update",
  entity: EntityRef,
  rules: EntityRules
): Promise<boolean> {
  const db = adapter.getDrizzle();
  const { dialect } = adapter.getCapabilities();
  const user = { id: person.userId };
  const verdict =
    entity.kind === "collection"
      ? await collectionGateVerdict({
          slug: entity.slug,
          action,
          user,
          principal: null,
          executor: db,
          rules,
          // Read from the command's own database, with its dialect's tables.
          permissionWithoutService: () =>
            hasPermission(person.userId, action, entity.slug, db, dialect),
        })
      : await singleGateVerdict({
          slug: entity.slug,
          action,
          user,
          principal: null,
          executor: db,
          rules,
        });
  return verdict.allowed;
}

/**
 * The needs `person` does not meet, each spelled as stored, in the order given; none when they
 * meet every one.
 */
export async function unmetNeeds(
  adapter: DrizzleAdapter,
  person: Pick<ResolvedPerson, "userId">,
  needs: readonly CommandNeed[],
  rules: EntityRules
): Promise<string[]> {
  const unmet: string[] = [];
  for (const need of needs) {
    const met =
      need.kind === "system"
        ? await hasPermission(
            person.userId,
            need.action,
            need.resource,
            adapter.getDrizzle(),
            adapter.getCapabilities().dialect
          )
        : await mayAct(adapter, person, need.action, need.entity, rules);
    const slug =
      need.kind === "system"
        ? permissionSlug(need.action, need.resource)
        : permissionSlug(need.action, need.entity.slug);
    if (!met && !unmet.includes(slug)) unmet.push(slug);
  }
  return unmet;
}

/** The entities of `entities` on which `person` may take `action`, by slug. */
export async function permittedEntities(
  adapter: DrizzleAdapter,
  person: Pick<ResolvedPerson, "userId">,
  action: "read" | "update",
  entities: readonly EntityRef[],
  rules: EntityRules
): Promise<Set<string>> {
  // Asked once per entity, however many of its parts are handed in: a refusal is remembered as
  // an allowance is.
  const asked = new Set<string>();
  const permitted = new Set<string>();
  for (const entity of entities) {
    const key = `${entity.kind}:${entity.slug}`;
    if (asked.has(key)) continue;
    asked.add(key);
    if (await mayAct(adapter, person, action, entity, rules)) {
      permitted.add(entity.slug);
    }
  }
  return permitted;
}
