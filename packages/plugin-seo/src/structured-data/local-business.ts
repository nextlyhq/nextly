/**
 * What a place of business is described with: its street address, opening
 * hours, phone, map point and the kind of business it is.
 *
 * Each is read from the shapes content models hold them in: an address as
 * text or as a group (`street`, `city`, `state`, `postalCode`, ...), hours as
 * text (`Mo-Fr 09:00-17:00`) or as rows of days with opening and closing
 * times, a map point as a group of latitude and longitude, and the kind of
 * business as a schema.org type, such as `AutoDealer`. A value that cannot be
 * read as what it says is left out, never guessed at.
 *
 * @module structured-data/local-business
 */
import type { StructuredDataNode } from "./graph";
import { node } from "./node-parts";
import { isRecord, numberOf, textOf } from "./values";

/** A JSON value, as a node holds it. */
type Json = StructuredDataNode[string];

/** The first of `keys` that `value` holds text under. */
function firstText(
  value: Readonly<Record<string, unknown>>,
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const text = textOf(value[key]);
    if (text !== undefined) return text;
  }
  return undefined;
}

/** A group's street, its second line after it where there is one. */
function streetOf(
  value: Readonly<Record<string, unknown>>
): string | undefined {
  const street = firstText(value, ["streetAddress", "street", "line1"]);
  const second = firstText(value, ["street2", "streetAddress2", "line2"]);
  return street === undefined || second === undefined
    ? street
    : `${street}, ${second}`;
}

/**
 * A street address as structured data states it, from text or a group: a
 * group's street, city, state or region, postal code and country, each in
 * the spellings content models use. A group without a street is none, since
 * a business is found by its street.
 */
export function postalAddressOf(
  value: unknown
): StructuredDataNode | undefined {
  if (isRecord(value)) {
    const parts = node({
      "@type": "PostalAddress",
      streetAddress: streetOf(value),
      addressLocality: firstText(value, ["addressLocality", "city", "town"]),
      addressRegion: firstText(value, [
        "addressRegion",
        "region",
        "state",
        "province",
      ]),
      postalCode: firstText(value, [
        "postalCode",
        "zipCode",
        "zip",
        "postcode",
      ]),
      addressCountry: firstText(value, ["addressCountry", "country"]),
    });
    return parts.streetAddress === undefined ? undefined : parts;
  }
  const street = textOf(value);
  return street === undefined
    ? undefined
    : { "@type": "PostalAddress", streetAddress: street };
}

/** A phone number as the page shows it; Google reads it with or without a country code. */
export function telephoneOf(value: unknown): string | undefined {
  return textOf(value);
}

/** `value` as a coordinate within `limit` degrees either side of zero. */
function degreesOf(value: unknown, limit: number): number | undefined {
  const degrees = numberOf(value);
  return degrees !== undefined && Math.abs(degrees) <= limit
    ? degrees
    : undefined;
}

/**
 * A map point, from a group holding its latitude and longitude (`lat` and
 * `lng` or `lon` too), as numbers or as numbers written as text. A point
 * missing either, or outside the globe, is none.
 */
export function geoOf(value: unknown): StructuredDataNode | undefined {
  if (!isRecord(value)) return undefined;
  const latitude = degreesOf(value.latitude ?? value.lat, 90);
  const longitude = degreesOf(
    value.longitude ?? value.lng ?? value.lon ?? value.long,
    180
  );
  if (latitude === undefined || longitude === undefined) return undefined;
  return { "@type": "GeoCoordinates", latitude, longitude };
}

/** Each day as schema.org names it, by the spellings a day is written in. */
const DAYS: Readonly<Record<string, string>> = Object.fromEntries(
  [
    ["Monday", "mo", "mon"],
    ["Tuesday", "tu", "tue", "tues"],
    ["Wednesday", "we", "wed"],
    ["Thursday", "th", "thu", "thur", "thurs"],
    ["Friday", "fr", "fri"],
    ["Saturday", "sa", "sat"],
    ["Sunday", "su", "sun"],
  ].flatMap(([day, ...short]) =>
    [day, ...short].map(spelling => [spelling.toLowerCase(), day])
  )
);

/** A day as schema.org's address for it, from any of its spellings. */
function dayOf(value: unknown): string | undefined {
  const text = textOf(value)
    ?.toLowerCase()
    .replace(/^https?:\/\/schema\.org\//, "");
  const day = text === undefined ? undefined : DAYS[text];
  return day === undefined ? undefined : `https://schema.org/${day}`;
}

/**
 * A time Nextly's time picker stored: a date and time on any day, of which
 * the time is meant, in UTC, as the picker stores it.
 */
function pickedTimeOf(value: unknown): string | undefined {
  const date =
    value instanceof Date
      ? value
      : typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value)
        ? new Date(value)
        : undefined;
  if (date === undefined || Number.isNaN(date.getTime())) return undefined;
  return date.toISOString().slice(11, 16);
}

/**
 * A time of day as `hh:mm` (or `hh:mm:ss` where seconds are given), from
 * `8:00`, `08:00`, `08:00:00`, or a time Nextly's time picker stored. `24:00`
 * is how closing at midnight is written; no other time past `23:59` is one.
 */
function timeOf(value: unknown): string | undefined {
  return pickedTimeOf(value) ?? writtenTimeOf(textOf(value));
}

/** Whether `hh:mm:ss` is on a clock: `00:00` to `23:59`, or midnight as `24:00`. */
function onTheClock(hours: number, minutes: number, seconds: number): boolean {
  return hours < 24 || (hours === 24 && minutes === 0 && seconds === 0);
}

/** A time written as text, `8:00`, `08:00` or `08:00:00`, as `hh:mm[:ss]`. */
function writtenTimeOf(text: string | undefined): string | undefined {
  const match = text?.match(/^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/);
  if (match === null || match === undefined) return undefined;
  const [, hours = "", minutes = "", seconds] = match;
  if (!onTheClock(Number(hours), Number(minutes), Number(seconds ?? 0))) {
    return undefined;
  }
  const time = `${hours.padStart(2, "0")}:${minutes}`;
  return seconds === undefined ? time : `${time}:${seconds}`;
}

/** The days a row of opening hours names: one, or a list. */
function daysOf(row: Readonly<Record<string, unknown>>): string[] {
  const named = row.days ?? row.dayOfWeek ?? row.day;
  const list = Array.isArray(named) ? named : [named];
  const days = list.map(dayOf).filter(day => day !== undefined);
  return [...new Set(days)];
}

/**
 * One row of opening hours (`{ days: ["Mon", "Tue"], opens: "08:00",
 * closes: "17:00" }`) as an `OpeningHoursSpecification`. A row without a
 * day, an opening time or a closing time it can read is none.
 */
function specificationOf(row: unknown): StructuredDataNode | undefined {
  if (!isRecord(row)) return undefined;
  const days = daysOf(row);
  const opens = timeOf(row.opens);
  const closes = timeOf(row.closes);
  if (days.length === 0 || opens === undefined || closes === undefined) {
    return undefined;
  }
  return {
    "@type": "OpeningHoursSpecification",
    dayOfWeek: days.length === 1 ? days[0] : days,
    opens,
    closes,
  };
}

/**
 * Opening hours as text (`Mo-Fr 09:00-17:00`), one line or several, or as
 * rows of days with opening and closing times. Rows that cannot be read are
 * left out; hours with no row or line left are none.
 */
export function openingHoursOf(value: unknown): Json | undefined {
  if (Array.isArray(value) && value.some(isRecord)) {
    const rows = value.map(specificationOf).filter(row => row !== undefined);
    return rows.length > 0 ? rows : undefined;
  }
  if (Array.isArray(value)) {
    const hours = value.map(textOf).filter(each => each !== undefined);
    return hours.length > 0 ? hours : undefined;
  }
  if (isRecord(value)) {
    const row = specificationOf(value);
    return row === undefined ? undefined : [row];
  }
  return textOf(value);
}

/**
 * Hours as `openingHoursOf` read them, split by the property each is
 * stated as: rows as specifications, text as text.
 */
export function openingHoursProperties(hours: Json | undefined): {
  openingHours?: Json;
  openingHoursSpecification?: Json;
} {
  if (hours === undefined) return {};
  const rows = Array.isArray(hours) && hours.every(isRecord);
  return rows ? { openingHoursSpecification: hours } : { openingHours: hours };
}

/**
 * Every schema.org type a local business may be described as: LocalBusiness
 * and each of its kinds, from schema.org's vocabulary
 * (https://schema.org/LocalBusiness), leaving out types superseded or still
 * pending there.
 */
const LOCAL_BUSINESS_TYPES: readonly string[] = [
  "LocalBusiness",
  "AccountingService",
  "AdultEntertainment",
  "AmusementPark",
  "AnimalShelter",
  "ArchiveOrganization",
  "ArtGallery",
  "Attorney",
  "Audiology",
  "AutoBodyShop",
  "AutoDealer",
  "AutomatedTeller",
  "AutomotiveBusiness",
  "AutoPartsStore",
  "AutoRental",
  "AutoRepair",
  "AutoWash",
  "Bakery",
  "BankOrCreditUnion",
  "BarOrPub",
  "BeautySalon",
  "BedAndBreakfast",
  "BikeStore",
  "BookStore",
  "BowlingAlley",
  "Brewery",
  "CafeOrCoffeeShop",
  "Campground",
  "Casino",
  "ChildCare",
  "ClothingStore",
  "ComedyClub",
  "CommunityHealth",
  "ComputerStore",
  "ConvenienceStore",
  "CovidTestingFacility",
  "DaySpa",
  "Dentist",
  "DepartmentStore",
  "Dermatology",
  "DietNutrition",
  "Distillery",
  "DryCleaningOrLaundry",
  "Electrician",
  "ElectronicsStore",
  "Emergency",
  "EmergencyService",
  "EmploymentAgency",
  "EntertainmentBusiness",
  "ExerciseGym",
  "FastFoodRestaurant",
  "FinancialService",
  "FireStation",
  "Florist",
  "FoodEstablishment",
  "FurnitureStore",
  "GardenStore",
  "GasStation",
  "GeneralContractor",
  "Geriatric",
  "GolfCourse",
  "GovernmentOffice",
  "GroceryStore",
  "Gynecologic",
  "HairSalon",
  "HardwareStore",
  "HealthAndBeautyBusiness",
  "HealthClub",
  "HobbyShop",
  "HomeAndConstructionBusiness",
  "HomeGoodsStore",
  "Hospital",
  "Hostel",
  "Hotel",
  "HousePainter",
  "HVACBusiness",
  "IceCreamShop",
  "IndividualPhysician",
  "InsuranceAgency",
  "InternetCafe",
  "JewelryStore",
  "LegalService",
  "Library",
  "LiquorStore",
  "Locksmith",
  "LodgingBusiness",
  "MedicalBusiness",
  "MedicalClinic",
  "MensClothingStore",
  "Midwifery",
  "MobilePhoneStore",
  "Motel",
  "MotorcycleDealer",
  "MotorcycleRepair",
  "MovieRentalStore",
  "MovieTheater",
  "MovingCompany",
  "MusicStore",
  "NailSalon",
  "NightClub",
  "Notary",
  "Nursing",
  "Obstetric",
  "OfficeEquipmentStore",
  "Oncologic",
  "Ophthalmology",
  "Optician",
  "Optometric",
  "Otolaryngologic",
  "OutletStore",
  "PawnShop",
  "Pediatric",
  "PetStore",
  "Pharmacy",
  "Physician",
  "PhysiciansOffice",
  "Physiotherapy",
  "PlasticSurgery",
  "Plumber",
  "Podiatric",
  "PoliceStation",
  "PostOffice",
  "PrimaryCare",
  "ProfessionalService",
  "Psychiatric",
  "PublicHealth",
  "PublicSwimmingPool",
  "RadioStation",
  "RealEstateAgent",
  "RecyclingCenter",
  "Resort",
  "Restaurant",
  "RoofingContractor",
  "SelfStorage",
  "ShoeStore",
  "ShoppingCenter",
  "SkiResort",
  "SportingGoodsStore",
  "SportsActivityLocation",
  "SportsClub",
  "StadiumOrArena",
  "Store",
  "TattooParlor",
  "TelevisionStation",
  "TennisComplex",
  "TireShop",
  "TouristInformationCenter",
  "ToyStore",
  "TravelAgency",
  "VacationRental",
  "WholesaleStore",
  "Winery",
];

/** Each type by its name in lower case, as a value may spell it. */
const LOCAL_BUSINESS_TYPE_BY_KEY: ReadonlyMap<string, string> = new Map(
  LOCAL_BUSINESS_TYPES.map(type => [type.toLowerCase(), type])
);

/**
 * The kind of business, as one of {@link LOCAL_BUSINESS_TYPES}: written as
 * the type (`AutoDealer`), in any case, or as its schema.org address. Any
 * other value is none, so the business is described as a LocalBusiness.
 */
export function businessTypeOf(value: unknown): string | undefined {
  const text = textOf(value)?.replace(/^https?:\/\/schema\.org\//, "");
  if (text === undefined) return undefined;
  return LOCAL_BUSINESS_TYPE_BY_KEY.get(text.toLowerCase());
}
