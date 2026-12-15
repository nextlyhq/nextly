/**
 * Money as the budgets and the ledger keep it: whole micro-dollars (millionths
 * of a US dollar), never a float, so sums stay exact on every database. A
 * dollar amount a person types is read as decimal text, digit by digit, and
 * never goes through floating-point arithmetic on the way in.
 */

/** Micro-dollars in one dollar. */
const MICRO_PER_USD = 1_000_000;

/** Tokens a price is given per: one million, as providers publish them. */
const TOKENS_PER_PRICE = 1_000_000n;

/**
 * A dollar amount as text: under a hundred million dollars, to the
 * micro-dollar. Wider than any monthly budget or price per million tokens,
 * and narrow enough that every amount stays a safe whole number of
 * micro-dollars.
 */
const USD = /^(\d{1,8})(?:\.(\d{1,6}))?$/;

/**
 * Whole micro-dollars from a dollar amount given as a number (`12.5`) or as
 * decimal text (`"12.50"`), or null when it isn't one: negative, more than six
 * decimal places, or past {@link USD}'s range. A number is read through its
 * shortest decimal spelling, which is the one a person typed.
 */
export function usdToMicro(value: number | string): number | null {
  const text = typeof value === "number" ? String(value) : value.trim();
  const match = USD.exec(text);
  if (match === null) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(6, "0"));
  return whole * MICRO_PER_USD + fraction;
}

/**
 * Micro-dollars as a person reads them in a message: dollars and cents
 * (`$12.50`), rounded up to the next cent, so an amount used is never shown
 * as less than it is.
 */
export function formatUsd(micro: number): string {
  const cents = Math.ceil(micro / 10_000);
  const dollars = Math.floor(cents / 100);
  return `$${dollars.toLocaleString("en-US")}.${String(cents % 100).padStart(2, "0")}`;
}

/**
 * Micro-dollars as exact decimal dollars (`12.5` for 12,500,000), for a
 * route's answer and a CSV cell: no rounding, so the figure reads back to the
 * same micro-dollars.
 */
export function microToUsd(micro: number): string {
  const whole = Math.floor(micro / MICRO_PER_USD);
  const fraction = String(micro % MICRO_PER_USD)
    .padStart(6, "0")
    .replace(/0+$/, "");
  return fraction === "" ? String(whole) : `${whole}.${fraction}`;
}

/** A model's price for one period: micro-dollars per million tokens, in and out. */
export interface TokenPrice {
  readonly inMicroUsdPerMillion: number;
  readonly outMicroUsdPerMillion: number;
}

/**
 * What a run's tokens cost at `price`, in whole micro-dollars rounded up:
 * `ceil((tokensIn × in + tokensOut × out) / 1,000,000)`. Worked in BigInt, as
 * a large run at a dear price passes the largest safe float integer before
 * the division.
 */
export function costMicroUsd(
  tokensIn: number,
  tokensOut: number,
  price: TokenPrice
): number {
  const total =
    BigInt(tokensIn) * BigInt(price.inMicroUsdPerMillion) +
    BigInt(tokensOut) * BigInt(price.outMicroUsdPerMillion);
  return Number((total + TOKENS_PER_PRICE - 1n) / TOKENS_PER_PRICE);
}
