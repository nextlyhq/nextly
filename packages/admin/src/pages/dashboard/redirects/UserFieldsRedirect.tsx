"use client";

/**
 * The user fields pages' old addresses under Users, each sent on to its
 * address under Builders: the list to the list, create to create, and a
 * field's edit page to that field's, so old links and bookmarks still arrive.
 * The redirect replaces the old address in the history, so Back does not
 * land on it and bounce forward again.
 */

import { useEffect, type JSX } from "react";

import { ROUTES, buildRoute } from "@admin/constants/routes";
import { useRouter } from "@admin/hooks/useRouter";
import { replaceTo } from "@admin/lib/navigation";

/**
 * The address under Builders for one of the old ones: `pathname` is the old
 * address as opened, `id` the field it names, if any.
 */
export function userFieldsAddress(pathname: string, id?: string): string {
  if (id) return buildRoute(ROUTES.USERS_FIELDS_EDIT, { id });
  if (pathname.replace(/\/+$/, "").endsWith("/create")) {
    return ROUTES.USERS_FIELDS_CREATE;
  }
  return ROUTES.USERS_FIELDS;
}

export default function UserFieldsRedirect(): JSX.Element {
  const { route } = useRouter();
  const rawId = route?.params?.id;
  const id = typeof rawId === "string" ? rawId : undefined;
  useEffect(() => {
    // The query and hash go along, so a `from` the rail reads, or a link's
    // place in the page, arrive as they were sent.
    const { pathname, search, hash } = window.location;
    replaceTo(`${userFieldsAddress(pathname, id)}${search}${hash}`);
  }, [id]);
  return <div className="h-32" aria-hidden="true" />;
}
