"use client";

/**
 * The user fields page's other addresses: the pages a field was once created
 * and edited on, and where the page was under Users. Each sends its visitor
 * to the page, where fields are added and edited in place, so old links and
 * bookmarks still arrive. The redirect replaces the old address in the
 * history, so Back does not land on it and bounce forward again.
 */

import { useEffect, type JSX } from "react";

import { ROUTES } from "@admin/constants/routes";
import { replaceTo } from "@admin/lib/navigation";

export default function UserFieldsRedirect(): JSX.Element {
  useEffect(() => {
    // The query and hash go along, so a `from` the rail reads, or a link's
    // place in the page, arrive as they were sent.
    const { search, hash } = window.location;
    replaceTo(`${ROUTES.USERS_FIELDS}${search}${hash}`);
  }, []);
  return <div className="h-32" aria-hidden="true" />;
}
