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
 * The outlet's one running number (TengSern, 28 Dec 2026): three digits, 001 to 999, then round again from 001.
 * `count` is how many have been given today, this one included.
 */
export const RUNNING_MAX = 999;
export const runningNumber = (count: number): string => String(((Math.max(1, Math.floor(count)) - 1) % RUNNING_MAX) + 1).padStart(3, "0");
/**
 * The number a till gives by itself when the server cannot be reached and the outlet uses no till letter: the one after the newest
 * running number it knows of today, passing over any that an order in progress still shows. Two tills cut off at the same time can
 * give the same number; an outlet that needs to rule that out turns the till letter on.
 */
export function nextRunningOffline(newestKnown: string | undefined, inUse: ReadonlySet<string>): string {
  let n = /^\d{3}$/.test(newestKnown ?? "") ? Number(newestKnown) : 0;
  for (let i = 0; i < RUNNING_MAX; i++) { n = (n % RUNNING_MAX) + 1; const s = String(n).padStart(3, "0"); if (!inUse.has(s)) return s; }
  return String((n % RUNNING_MAX) + 1).padStart(3, "0");
}

/** How an outlet numbers its orders (TengSern, 28 Dec 2026): a running number that restarts each day, or the end of the customer's phone number. */
export type QueueStyle = "running" | "phone";
export const QUEUE_STYLES: readonly QueueStyle[] = ["running", "phone"];
/** How many digits of the phone number make the queue number. */
export const PHONE_QUEUE_DIGITS = 3;

/**
 * Queue number from the customer's phone number: its last 3 digits, no prefix (TengSern, 28 Dec 2026; spec 11.2 had 4).
 * If another active order already holds it, try base+A, base+B... and take the first free one, so a
 * number freed by a completed order is reused. Returns undefined when there are fewer than 8 digits.
 */
export function collectionNumber(phone: string | undefined, taken: ReadonlySet<string>): string | undefined {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 8) return undefined;
  const base = digits.slice(-PHONE_QUEUE_DIGITS);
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

// ---- the same amount in Mandarin (Virtual Soundbox handbook 8.3). DRAFT wording: the handbook's open item 2 asks for a native speaker's
// check before a live merchant uses it. ----
const ZH = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
/** 1 to 9999 in Chinese numerals. `lead` = it starts the whole number, where 10 to 19 are said 十, 十一... and not 一十. */
const zhSection = (n: number, lead: boolean): string => {
  const d = [Math.floor(n / 1000), Math.floor(n / 100) % 10, Math.floor(n / 10) % 10, n % 10];
  const unit = ["千", "百", "十", ""];
  let out = "", gap = false;
  d.forEach((x, i) => {
    if (!x) { gap = out !== ""; return; }
    if (gap) out += "零";
    gap = false;
    out += i === 2 && x === 1 && out === "" && lead ? "十" : `${i === 0 && x === 2 ? "两" : ZH[x]}${unit[i]}`;
  });
  return out;
};
/** A whole number up to 99,999,999 in Chinese numerals: 1250 is 一千二百五十, 10100 is 一万零一百, 20000 is 两万. */
const zhWhole = (n: number): string => {
  if (n === 0) return ZH[0]!;
  const wan = Math.floor(n / 10_000), rest = n % 10_000;
  if (!wan) return zhSection(rest, true);
  return `${wan === 2 ? "两" : zhSection(wan, true)}万${rest ? `${rest < 1000 ? "零" : ""}${zhSection(rest, false)}` : ""}`;
};
/** The largest amount the Mandarin wording is written for; above it the announcement is in English. */
export const SPOKEN_ZH_MAX_CENTS = 9_999_999_999;
/**
 * A money amount as it is said aloud in Mandarin, in 元, 角 and 分: 1250 is 十二元五角, 1205 is 十二元零五分, 50 is 五角, 200 is 两元,
 * 125000 is 一千二百五十元. Null for an amount it is not written for: the caller then says it in English, never wrong.
 */
export function spokenAmountZh(cents: number): string | null {
  if (!Number.isFinite(cents) || cents < 0 || Math.round(cents) > SPOKEN_ZH_MAX_CENTS) return null;
  const c = Math.round(cents);
  const d = Math.floor(c / 100), jiao = Math.floor((c % 100) / 10), fen = c % 10;
  const two = (x: number) => (x === 2 ? "两" : ZH[x]!);
  const dollars = d ? `${d === 2 ? "两" : zhWhole(d)}元` : "";
  const small = `${jiao ? `${two(jiao)}角` : ""}${fen ? `${!jiao && d ? "零" : ""}${two(fen)}分` : ""}`;
  return dollars + small || "零元";
}
