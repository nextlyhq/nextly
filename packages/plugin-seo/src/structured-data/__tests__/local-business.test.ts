/**
 * A place of business read from the shapes content models keep it in.
 *
 * What each case pins:
 * - an address group's state, postal code and second street line reach the
 *   PostalAddress, in the spellings content models use;
 * - rows of days and times become OpeningHoursSpecification, times written
 *   as text or stored by Nextly's time picker alike, a row it cannot read
 *   is left out, and text hours stay text;
 * - a map point outside the globe, or missing half, is none;
 * - a kind of business is one of schema.org's LocalBusiness types, matched
 *   in any case, and anything else is none.
 */
import { describe, expect, it } from "vitest";

import {
  businessTypeOf,
  geoOf,
  openingHoursOf,
  openingHoursProperties,
  postalAddressOf,
} from "../local-business";

describe("postalAddressOf", () => {
  it("reads a state, a zip code and a second street line", () => {
    expect(
      postalAddressOf({
        street: "1 Main St",
        street2: "Unit 4",
        city: "Springfield",
        state: "CO",
        zipCode: "80525",
      })
    ).toEqual({
      "@type": "PostalAddress",
      streetAddress: "1 Main St, Unit 4",
      addressLocality: "Springfield",
      addressRegion: "CO",
      postalCode: "80525",
    });
  });

  it("is none for a group without a street", () => {
    expect(postalAddressOf({ city: "Springfield", state: "CO" })).toBe(
      undefined
    );
  });
});

describe("openingHoursOf", () => {
  it("reads each day's spelling and writes times as hh:mm", () => {
    expect(
      openingHoursOf([
        {
          dayOfWeek: ["mo", "TUE", "https://schema.org/Wednesday"],
          opens: "8:00",
          closes: "17:00:00",
        },
      ])
    ).toEqual([
      {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: [
          "https://schema.org/Monday",
          "https://schema.org/Tuesday",
          "https://schema.org/Wednesday",
        ],
        opens: "08:00",
        closes: "17:00:00",
      },
    ]);
  });

  it("reads a time Nextly's time picker stored, as the time it shows", () => {
    expect(
      openingHoursOf([
        {
          days: ["Mon"],
          opens: "1970-01-01T08:00:00.000Z",
          closes: new Date("1970-01-01T17:30:00.000Z"),
        },
      ])
    ).toEqual([
      {
        "@type": "OpeningHoursSpecification",
        dayOfWeek: "https://schema.org/Monday",
        opens: "08:00",
        closes: "17:30",
      },
    ]);
  });

  it("takes 24:00 as closing at midnight, and no other time past 23:59", () => {
    const row = (closes: string) =>
      openingHoursOf([{ days: "Fri", opens: "18:00", closes }]);

    expect(row("24:00")).toHaveLength(1);
    expect(row("24:30")).toBe(undefined);
    expect(row("24:00:01")).toBe(undefined);
    expect(row("23:60")).toBe(undefined);
  });

  it("leaves out a row it cannot read, and is none where no row is left", () => {
    const rows = [
      { days: ["Funday"], opens: "08:00", closes: "17:00" },
      { days: ["Mon"], opens: "8am", closes: "17:00" },
      { days: ["Mon"], opens: "08:00" },
      { days: ["Sun"], opens: "25:00", closes: "26:00" },
    ];

    expect(openingHoursOf(rows)).toBe(undefined);
    expect(
      openingHoursOf([
        ...rows,
        { days: "Sun", opens: "10:00", closes: "14:00" },
      ])
    ).toHaveLength(1);
  });

  it("keeps text hours as text, and states each kind by its own property", () => {
    const text = openingHoursOf(["Mo-Fr 09:00-17:00", " "]);
    expect(text).toEqual(["Mo-Fr 09:00-17:00"]);
    expect(openingHoursProperties(text)).toEqual({
      openingHours: ["Mo-Fr 09:00-17:00"],
    });

    const rows = openingHoursOf({
      days: "Mon",
      opens: "09:00",
      closes: "17:00",
    });
    expect(openingHoursProperties(rows)).toEqual({
      openingHoursSpecification: [
        {
          "@type": "OpeningHoursSpecification",
          dayOfWeek: "https://schema.org/Monday",
          opens: "09:00",
          closes: "17:00",
        },
      ],
    });
  });
});

describe("geoOf", () => {
  it("reads latitude and longitude as numbers or text, in either spelling", () => {
    expect(geoOf({ lat: "40.5", lng: -105 })).toEqual({
      "@type": "GeoCoordinates",
      latitude: 40.5,
      longitude: -105,
    });
  });

  it.each([
    ["outside the globe", { latitude: 91, longitude: 0 }],
    ["missing its longitude", { latitude: 40 }],
    ["not a number", { latitude: "north", longitude: 0 }],
    ["text", "40.5, -105"],
  ])("is none for a point %s", (_, value) => {
    expect(geoOf(value)).toBe(undefined);
  });
});

describe("businessTypeOf", () => {
  it("is a LocalBusiness type in any case, or its schema.org address", () => {
    expect(businessTypeOf("autodealer")).toBe("AutoDealer");
    expect(businessTypeOf("https://schema.org/Store")).toBe("Store");
  });

  it("is none for a type that is not a kind of local business", () => {
    expect(businessTypeOf("Organization")).toBe(undefined);
    expect(businessTypeOf("Product")).toBe(undefined);
  });
});
