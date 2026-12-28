import { describe, expect, it } from "vitest";
import { collectionNumber, nextRunningOffline, runningNumber } from "../src/index.js";

describe("collectionNumber (TengSern 28 Dec 2026, the last 3 digits so people answer to their phone number)", () => {
  it("is the last 3 digits of the phone, no prefix", () => {
    expect(collectionNumber("+65 9678 1234", new Set())).toBe("234");
    expect(collectionNumber("33336666", new Set())).toBe("666");
    expect(collectionNumber("+65 9179 6997", new Set())).toBe("997");
  });
  it("adds A, B... from the set actually in use; first free wins", () => {
    expect(collectionNumber("33336666", new Set(["666"]))).toBe("666A");
    expect(collectionNumber("33336666", new Set(["666", "666A"]))).toBe("666B");
    expect(collectionNumber("33336666", new Set(["666", "666B"]))).toBe("666A");
  });
  it("reuses a freed base number", () => {
    expect(collectionNumber("33336666", new Set(["666A"]))).toBe("666");
  });
  it("the seeded example: an active 567 gives 567A", () => {
    expect(collectionNumber("+65 8123 4567", new Set(["567"]))).toBe("567A");
  });
  it("needs a phone number of at least 8 digits", () => {
    expect(collectionNumber(undefined, new Set())).toBeUndefined();
    expect(collectionNumber("1234567", new Set())).toBeUndefined();
  });
});

describe("the outlet's running number (TengSern, 28 Dec 2026: 3 digits, no prefix, round again after 999)", () => {
  it("is 001 to 999, then 001 again", () => {
    expect([1, 2, 42, 999, 1000, 1001, 1998, 1999].map(runningNumber)).toEqual(["001", "002", "042", "999", "001", "002", "999", "001"]);
  });
  it("a till cut off from the server goes on from the newest number it knows, passing over numbers still in use", () => {
    expect(nextRunningOffline(undefined, new Set())).toBe("001");
    expect(nextRunningOffline("041", new Set())).toBe("042");
    expect(nextRunningOffline("999", new Set())).toBe("001");
    expect(nextRunningOffline("998", new Set(["999", "001"]))).toBe("002");
    expect(nextRunningOffline("A007", new Set())).toBe("001"); // a till-letter number is not part of this count
  });
});
