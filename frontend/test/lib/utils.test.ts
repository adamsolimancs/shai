import { describe, expect, it } from "vitest";

import { containsBannedTerm, decodeSegment, slugifySegment, unslugifySegment } from "@/lib/utils";

describe("utils", () => {
  it("detects banned terms", () => {
    expect(containsBannedTerm("clean input")).toBe(false);
    expect(containsBannedTerm("This is ShIt")).toBe(true);
  });

  it("reads a name from an address once, and gives up on broken ones", () => {
    expect(decodeSegment("LeBron%20James")).toBe("LeBron James");
    expect(decodeSegment("nikola-%C4%91uri%C5%A1i%C4%87")).toBe("nikola-đurišić");
    expect(decodeSegment("100%2525")).toBe("100%25");
    expect(["%E0%A4%A", "%", "%FF", "a%2"].map(decodeSegment)).toEqual([null, null, null, null]);
  });

  it("slugifies segments", () => {
    expect(slugifySegment("  Jalen Brunson ")).toBe("jalen-brunson");
    expect(slugifySegment("LeBron James!!!")).toBe("lebron-james");
    expect(slugifySegment("Luka Dončić")).toBe("luka-doncic");
    expect(slugifySegment("Nikola Jokić")).toBe("nikola-jokic");
    // These letters are not an accent on another letter, so normalizing leaves them alone.
    expect(slugifySegment("Nikola Đurišić")).toBe("nikola-durisic");
    expect(slugifySegment("Bjørn Łukasz Yılmaz")).toBe("bjorn-lukasz-yilmaz");
    expect(slugifySegment("ĐØŁ")).toBe("dol");
    expect(slugifySegment(undefined)).toBe("");
  });

  it("unslugifies segments", () => {
    expect(unslugifySegment("lebron-james")).toBe("Lebron James");
    expect(unslugifySegment("")).toBe("");
  });
});
