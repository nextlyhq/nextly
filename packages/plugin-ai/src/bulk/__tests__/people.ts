/**
 * The people and API keys the suite of AI jobs over many entries acts as, on
 * the site it runs on: real accounts with the permissions a case names, each
 * with a real session.
 */
import type { TestNextly } from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";

/** What somebody who runs the suite's jobs holds. */
export const RUNS_BULK = [
  "use-ai",
  "run-bulk-ai-jobs",
  "read-posts",
  "update-posts",
] as const;

export interface Person {
  readonly id: string;
  readonly roleId: string;
  readonly as: { cookie: string };
}

/** What makes the suite's people, their roles and their keys. */
export interface BulkPeople {
  /** An API key of `who`'s, on their role: how a request carries it. */
  keyOf(who: Person, name: string): Promise<{ bearer: string }>;
  /** The ids of the permissions `slugs` name, in their order. */
  permissionIds(slugs: readonly string[]): Promise<string[]>;
  /** Somebody signed in who holds `slugs`, or no role where none are given. */
  person(slugs?: readonly string[]): Promise<Person>;
  /** The id of a new role that holds `slugs`. */
  roleOf(name: string, slugs: readonly string[]): Promise<string>;
}

/** Makes people and keys on `site`, asked for at each call, since it starts after this. */
export function bulkPeople(site: () => TestNextly): BulkPeople {
  let made = 0;
  const keyOf = async (who: Person, name: string) => {
    const key = await site().nextly.apiKeys.create({
      userId: who.id,
      name,
      tokenType: "role-based",
      roleId: who.roleId,
      expiresIn: "30d",
    });
    return { bearer: key.key };
  };
  const permissionIds = async (slugs: readonly string[]) => {
    const { items } = await site().nextly.permissions.find({
      overrideAccess: true,
      limit: 1000,
    });
    return slugs.map(slug => {
      const found = items.find(each => each.slug === slug);
      if (found === undefined) throw new Error(`no permission ${slug}`);
      return String(found.id);
    });
  };
  const roleOf = async (name: string, slugs: readonly string[]) => {
    const role = await site().nextly.roles.create({
      data: {
        name: `holds ${name}`,
        slug: `holds-${name}`,
        permissionIds: await permissionIds(slugs),
      },
    });
    return String(role.item.id);
  };
  const person = async (slugs?: readonly string[]): Promise<Person> => {
    made += 1;
    const name = `person-${made}`;
    const email = `${name}@bulk.test`;
    const created = await site().nextly.users.create({
      email,
      password: "Password123!",
      data: { name, isActive: true },
    });
    const id = String((created.item as { id: string | number }).id);
    let roleId = "";
    if (slugs !== undefined) {
      roleId = await roleOf(name, slugs);
      const given = await new ServiceContainer(
        site().adapter
      ).userRoles.assignRoleToUser(id, roleId);
      if (!given.success) throw new Error(given.message);
    }
    const token = await signAccessToken(
      buildClaims({
        userId: id,
        email,
        name,
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env["NEXTLY_SECRET"] ?? ""
    );
    return { id, roleId, as: { cookie: `nextly_session=${token}` } };
  };
  return { keyOf, permissionIds, person, roleOf };
}
