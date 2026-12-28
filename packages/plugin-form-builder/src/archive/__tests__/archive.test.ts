/**
 * The Forms plugin's archive hook, read as core reads it: a label for every
 * collection the plugin contributes, and the file ids a submission's answers
 * name moved where an import moved the files.
 */
import { describe, expect, it } from "vitest";

import { formBuilder } from "../../plugin";
import { fileAnswers } from "../file-answers";

const FILE = "0190f5d2-6c1a-7b3e-9f00-000000000001";
const OTHER_FILE = "0190f5d2-6c1a-7b3e-9f00-000000000002";
const MEDIA = "0190f5d2-6c1a-7b3e-9f00-000000000003";
const NEW_FILE = "0190f5d2-6c1a-7b3e-9f00-00000000000a";
const NEW_MEDIA = "0190f5d2-6c1a-7b3e-9f00-00000000000c";

/** What an import gave the files and the media item it brought. */
function at(reference: { collection: string; id: string } | { url: string }) {
  if (!("collection" in reference)) return undefined;
  if (reference.collection === "form-files" && reference.id === FILE) {
    return NEW_FILE;
  }
  if (reference.collection === "media" && reference.id === MEDIA) {
    return NEW_MEDIA;
  }
  return undefined;
}

describe("the Forms plugin's archive hook", () => {
  it("labels every collection the plugin contributes", () => {
    const { plugin } = formBuilder();
    const declared = plugin.contributes?.archive;
    const labels = Object.fromEntries(
      (plugin.contributes?.collections ?? []).map(collection => [
        collection.slug,
        declared?.collections?.[collection.slug]?.label ?? "unlabelled",
      ])
    );
    expect(labels).toEqual({
      forms: "content",
      "form-submissions": "personal",
      "form-submission-sends": "runtime",
      "form-uploads": "personal",
      "form-files": "personal",
      "form-submission-resends": "runtime",
    });
    // The people a form emails go only where people may.
    expect(declared?.collections?.forms?.fields).toEqual({
      notifications: "personal",
    });
    // Delivery records come back with a backup, never in an export.
    expect(
      declared?.collections?.["form-submission-sends"]?.keptInBackups
    ).toBe(true);
  });

  it("moves the file ids a submission's answers name, and nothing else", () => {
    const data = {
      name: "Ada",
      cv: FILE,
      papers: [OTHER_FILE, FILE],
      photo: MEDIA,
      note: "see 0190f5d2 in the archive",
      count: 3,
    };
    expect(fileAnswers.visit(data, at, undefined)).toEqual({
      name: "Ada",
      cv: NEW_FILE,
      papers: [OTHER_FILE, NEW_FILE],
      photo: NEW_MEDIA,
      note: "see 0190f5d2 in the archive",
      count: 3,
    });
    // Nothing moved: the same value back, untouched.
    const unmoved = { name: "Grace", cv: OTHER_FILE };
    expect(fileAnswers.visit(unmoved, at, undefined)).toBe(unmoved);
  });

  it("offers only ids, so a text answer is never taken for a file", () => {
    const asked: string[] = [];
    fileAnswers.visit(
      { name: "Ada", cv: FILE },
      reference => {
        if ("collection" in reference) asked.push(reference.id);
        return undefined;
      },
      // This shape reads no lookups.
      undefined
    );
    expect(asked).toEqual([FILE, FILE]);
  });
});
