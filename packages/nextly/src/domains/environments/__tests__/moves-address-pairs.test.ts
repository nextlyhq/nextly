/**
 * The addresses a copy moves from the source's files to the target's, and
 * the content settings rewritten by them.
 *
 * Each case names a source that stores its files one way and a target that
 * stores them another, since a copy between two sites on the same storage
 * shape and keys moves nothing but full addresses on the source's origin.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import {
  copyAddressPairs,
  rewriteSettingAddresses,
} from "../moves/address-pairs";

const ORIGINS = {
  source: "https://harborcafe.com",
  target: "https://staging.harborcafe.com",
};

describe("the addresses a copy moves", () => {
  it("moves a file the source keeps at a path, and its full address on the source's site", () => {
    const pairs = copyAddressPairs(
      [
        {
          source: { url: "/uploads/logo.png" },
          target: { url: "https://cdn.example/staging/logo-1.png" },
        },
      ],
      ORIGINS
    );
    expect(Object.fromEntries(pairs)).toEqual({
      "/uploads/logo.png": "https://cdn.example/staging/logo-1.png",
      "https://harborcafe.com/uploads/logo.png":
        "https://cdn.example/staging/logo-1.png",
    });
  });

  it("answers a full address with a full one on the target's site, and a path as the target's record holds it", () => {
    const pairs = copyAddressPairs(
      [
        {
          source: { url: "https://bucket.example/prod/logo.png" },
          target: { url: "/uploads/logo.png" },
        },
        {
          source: { url: "/uploads/photo.jpg" },
          target: { url: "/uploads/photo-2.jpg" },
        },
      ],
      ORIGINS
    );
    expect(Object.fromEntries(pairs)).toEqual({
      "https://bucket.example/prod/logo.png":
        "https://staging.harborcafe.com/uploads/logo.png",
      "/uploads/photo.jpg": "/uploads/photo-2.jpg",
      "https://harborcafe.com/uploads/photo.jpg":
        "https://staging.harborcafe.com/uploads/photo-2.jpg",
    });
  });

  it("moves each thumbnail to the target's, or to the target's original where it has none yet", () => {
    const pairs = copyAddressPairs(
      [
        {
          source: {
            url: "https://bucket.example/a.png",
            thumbnailUrl: "https://bucket.example/a-thumb.png",
            thumbnail96Url: "https://bucket.example/a-96.png",
            thumbnail320Url: null,
          },
          target: {
            url: "https://cdn.example/a.png",
            thumbnailUrl: "https://cdn.example/a-thumb.png",
          },
        },
      ],
      ORIGINS
    );
    expect(Object.fromEntries(pairs)).toEqual({
      "https://bucket.example/a.png": "https://cdn.example/a.png",
      "https://bucket.example/a-thumb.png": "https://cdn.example/a-thumb.png",
      "https://bucket.example/a-96.png": "https://cdn.example/a.png",
    });
  });

  it("moves the item's own route address on the source's site to the target's item", () => {
    const pairs = copyAddressPairs(
      [
        {
          source: { id: "m-prod", url: "/uploads/a.png" },
          target: { id: "m-staging", url: "/uploads/a.png" },
        },
      ],
      ORIGINS
    );
    expect(pairs.get("https://harborcafe.com/api/media/m-prod/raw")).toBe(
      "https://staging.harborcafe.com/api/media/m-staging/raw"
    );
    // The same path on both sites stays as it is: nothing moves it.
    expect(pairs.has("/uploads/a.png")).toBe(false);
    expect(pairs.get("https://harborcafe.com/uploads/a.png")).toBe(
      "https://staging.harborcafe.com/uploads/a.png"
    );
  });

  it("pairs only what the records hold when neither site's address is known", () => {
    const pairs = copyAddressPairs(
      [
        {
          source: { id: "m1", url: "/uploads/a.png" },
          target: { id: "m2", url: "/media/a.png" },
        },
      ],
      { source: null, target: null }
    );
    expect(Object.fromEntries(pairs)).toEqual({
      "/uploads/a.png": "/media/a.png",
    });
  });

  it("keeps the first answer for an address two records hold", () => {
    const pairs = copyAddressPairs(
      [
        { source: { url: "/uploads/a.png" }, target: { url: "/m/a.png" } },
        { source: { url: "/uploads/a.png" }, target: { url: "/m/a-1.png" } },
      ],
      { source: null, target: null }
    );
    expect(pairs.get("/uploads/a.png")).toBe("/m/a.png");
  });

  it("refuses a site address that is not a full web address", () => {
    for (const source of ["harborcafe.com", "ftp://harborcafe.com"]) {
      let refusal: unknown;
      try {
        copyAddressPairs([], { source, target: null });
      } catch (error) {
        refusal = error;
      }
      expect(NextlyError.isCode(refusal, "INVALID_INPUT"), source).toBe(true);
    }
  });
});

describe("content settings rewritten by a copy's addresses", () => {
  const pairs = copyAddressPairs(
    [
      {
        source: { url: "/uploads/logo.png" },
        target: { url: "https://cdn.example/staging/logo.png" },
      },
    ],
    ORIGINS
  );

  it("move a value that is exactly a moved address, and one under src or url in JSON", () => {
    const blocks = {
      formatVersion: 1,
      nodes: [{ id: "n1", type: "image", props: { src: "/uploads/logo.png" } }],
    };
    const rewritten = rewriteSettingAddresses(
      {
        site_settings: [
          {
            id: "default",
            application_name: "Harbor Café",
            logo_url: "https://harborcafe.com/uploads/logo.png",
          },
        ],
        email_templates: [
          { id: "t1", blocks },
          // SQLite hands JSON back as text, which stays text.
          { id: "t2", blocks: JSON.stringify(blocks) },
        ],
      },
      pairs
    );
    const moved = {
      ...blocks,
      nodes: [
        {
          id: "n1",
          type: "image",
          props: { src: "https://cdn.example/staging/logo.png" },
        },
      ],
    };
    expect(rewritten).toEqual({
      site_settings: [
        {
          id: "default",
          application_name: "Harbor Café",
          logo_url: "https://cdn.example/staging/logo.png",
        },
      ],
      email_templates: [
        { id: "t1", blocks: moved },
        { id: "t2", blocks: JSON.stringify(moved) },
      ],
    });
  });

  it("keep every other value, a moved address written inside other text among them", () => {
    const rows = {
      site_settings: [
        {
          id: "default",
          application_name: "Our logo: https://harborcafe.com/uploads/logo.png",
          logo_url: "https://elsewhere.example/logo.png",
          custom_sidebar_groups: '[{"slug":"blog","url":"/admin/blog"}]',
        },
      ],
    };
    expect(rewriteSettingAddresses(rows, pairs)).toEqual(rows);
  });
});
