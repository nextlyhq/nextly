import { Button } from "@nextlyhq/ui";
import type { JSX } from "react";

import { Link } from "@admin/components/ui/link";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import { wayBackFor } from "@admin/lib/permissions/authorization";

/**
 * Where the way back from a content screen leads this reader, and what it
 * says (`wayBackFor`): the builder's list of collections or Singles for a
 * reader who may change the schema, the Dashboard for anyone else.
 */
export function useWayBack(list: "collections" | "singles"): {
  href: string;
  label: string;
} {
  return wayBackFor(useBranding(), list);
}

/**
 * The way back from a content screen that cannot show its document
 * (`useWayBack`), so the click never ends on a screen that refuses the reader.
 * Its own component, so the pages that draw it ask the workspace answer only
 * where they need it.
 */
export function WayBackLink({
  list,
}: {
  list: "collections" | "singles";
}): JSX.Element {
  const wayBack = useWayBack(list);
  return (
    <Link href={wayBack.href}>
      <Button variant="outline">← Back to {wayBack.label}</Button>
    </Link>
  );
}
