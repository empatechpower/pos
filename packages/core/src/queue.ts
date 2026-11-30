/**
 * Queue numbers must be issuable with no network, so there is no global counter.
 * Each device owns a short code (A, B, C...) and its own daily counter: "A042".
 * Two offline tablets can never issue the same number.
 */
export function formatQueueNumber(deviceCode: string, counter: number): string {
  return `${deviceCode}${String(counter).padStart(3, "0")}`;
}

/** Next counter for this device on this business day, given numbers already issued today. */
export function nextQueueCounter(deviceCode: string, issuedToday: readonly string[]): number {
  let max = 0;
  for (const n of issuedToday) {
    if (!n.startsWith(deviceCode)) continue;
    const c = Number(n.slice(deviceCode.length));
    if (Number.isFinite(c) && c > max) max = c;
  }
  return max + 1;
}

/**
 * Collection number for an order that has a phone number (spec 11.2): the last 4 digits, no prefix.
 * If another active order already holds it, try base+A, base+B... and take the first free one, so a
 * number freed by a completed order is reused. Returns undefined when there are fewer than 8 digits.
 */
export function collectionNumber(phone: string | undefined, taken: ReadonlySet<string>): string | undefined {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 8) return undefined;
  const base = digits.slice(-4);
  if (!taken.has(base)) return base;
  for (let i = 0; i < 26; i++) {
    const c = `${base}${String.fromCharCode(65 + i)}`;
    if (!taken.has(c)) return c;
  }
  return undefined;
}

/**
 * Which orders just became ready, for the queue board to chime and announce (handover 7.3). `previous` is the set of order ids that were
 * already on the Ready list the last time the board looked; an order that was there before is never announced again.
 */
export function newlyReady(previous: ReadonlySet<string>, ready: ReadonlyArray<{ orderId: string; queueNumber?: string }>): string[] {
  return ready.filter((o) => !previous.has(o.orderId) && o.queueNumber).map((o) => o.queueNumber!);
}

/** A collection number as it is said aloud, one character at a time: "34567A" is "3 4 5 6 7 A", "W001" is "W 0 0 1". */
export const spokenNumber = (queueNumber: string): string => Array.from(queueNumber).join(" ");

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const under1000 = (n: number): string => {
  const h = Math.floor(n / 100), r = n % 100;
  const tail = r < 20 ? (r || !h ? ONES[r]! : "") : `${TENS[Math.floor(r / 10)]}${r % 10 ? `-${ONES[r % 10]}` : ""}`;
  return [h ? `${ONES[h]} hundred` : "", tail].filter(Boolean).join(" and ");
};
const wholeNumber = (n: number): string => {
  if (n < 1000) return under1000(n);
  const m = Math.floor(n / 1_000_000), t = Math.floor((n % 1_000_000) / 1000), r = n % 1000;
  return [m ? `${under1000(m)} million` : "", t ? `${under1000(t)} thousand` : "", r ? (r < 100 ? `and ${under1000(r)}` : under1000(r)) : ""].filter(Boolean).join(" ");
};
/**
 * A money amount as it is said aloud, written out so every device's voice says it the same way:
 * 1250 is "twelve dollars and fifty cents", 500 is "five dollars", 5 is "five cents", 100100 is "one thousand and one dollars".
 */
export function spokenAmount(cents: number): string {
  const c = Math.max(0, Math.round(cents));
  const d = Math.floor(c / 100), r = c % 100;
  const dollars = d ? `${wholeNumber(d)} dollar${d === 1 ? "" : "s"}` : "";
  const small = r ? `${wholeNumber(r)} cent${r === 1 ? "" : "s"}` : "";
  return dollars && small ? `${dollars} and ${small}` : dollars || small || "zero dollars";
}
