/**
 * The Content menu group setting, as a developer types it: `admin.group`, the
 * group's name as shown, on both a collection's and a Single's admin options,
 * and the deprecated `sidebarGroup` still accepted beside it. Compiled by
 * `pnpm check-types`. These types held before `group` became the Content
 * menu group, so this file pins that the setting stays a plain string on
 * both; what changed (the `@deprecated` tag and the docs of `group`) is read
 * in `content-menu-group-options.test.ts`, since no type assertion can see it.
 */
import type { SingleAdminOptions } from "../../../singles/config/types";
import type { CollectionAdminOptions } from "../define-collection";

/** `Exact<A, B>` is `false` when the two types differ in either direction. */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

declare function assertType<T extends true>(proof: T): void;

assertType<Exact<CollectionAdminOptions["group"], string | undefined>>(true);
assertType<Exact<SingleAdminOptions["group"], string | undefined>>(true);
assertType<Exact<CollectionAdminOptions["sidebarGroup"], string | undefined>>(
  true
);
assertType<Exact<SingleAdminOptions["sidebarGroup"], string | undefined>>(true);

// The shape "How groups work" writes, on both.
const posts: CollectionAdminOptions = { group: "Blog" };
const header: SingleAdminOptions = { group: "Site" };
void posts;
void header;
