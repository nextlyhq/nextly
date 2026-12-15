"use client";

/**
 * The page's checks in the editor's top bar: the builder's count and list
 * (`PageChecksChip`), told what would hold the page's publishing back (the
 * fields its Publish would refuse now, by the editor's own publish rules)
 * and how to reach each finding from either view. A field's check opens
 * Details at the field; a block's check brings the page back before it
 * selects the block.
 *
 * @module admin/editor/top-bar/page-checks-control
 */
import type { PageFacts } from "@nextlyhq/builder";
import { PageChecksChip, useLatestCallback } from "@nextlyhq/builder/shell";
import {
  useDocumentDetails,
  useDocumentPublishHolds,
} from "@nextlyhq/plugin-sdk/admin";
import * as React from "react";

type ChipProps = React.ComponentProps<typeof PageChecksChip>;

export function PageChecksControl(
  props: Omit<ChipProps, "onShowField" | "onShowCanvas">
): React.JSX.Element {
  const holds = useDocumentPublishHolds();
  const details = useDocumentDetails();
  // The holds as facts, the same value while they say the same: the checks
  // run again only when what holds publishing changes.
  const said =
    holds === null
      ? null
      : JSON.stringify(
          holds.map(({ path, label, message }) => [path, label, message])
        );
  const given = props.facts;
  const facts = React.useMemo<PageFacts | undefined>(() => {
    if (said === null) return given;
    const publishHolds = (JSON.parse(said) as [string, string, string][]).map(
      ([path, label, message]) => ({ path, label, message })
    );
    return { ...given, publishHolds };
  }, [given, said]);
  // A field's fix: the editor's own way to it, which opens Details at the
  // field; Details at least, where that can't.
  const showField = useLatestCallback((path: string) => {
    const hold = holds?.find(each => each.path === path);
    if (hold?.show() !== true) details?.show(true);
  });
  // A block's fix acts on the canvas, which Details stands in for.
  const showCanvas = useLatestCallback(() => {
    if (details?.shown === true) details.show(false);
  });
  return (
    <PageChecksChip
      {...props}
      {...(facts === undefined ? {} : { facts })}
      onShowField={showField}
      onShowCanvas={showCanvas}
    />
  );
}
