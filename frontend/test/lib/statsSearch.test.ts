import { describe, expect, it } from "vitest";

import { EXAMPLES, parseQuestion, rankScorers, type Game, type PlayerLine } from "@/lib/statsSearch";

describe("parseQuestion", () => {
  it.each([
    ["Who beat their scoring average by the most?", { kind: "relative", maxMinutes: undefined }],
    ["who scored the MOST points", { kind: "points", maxMinutes: undefined }],
    ["Top scorers under 30 minutes", { kind: "points", maxMinutes: 30 }],
    ["Only include players who played less than 25 minutes", { kind: "relative", maxMinutes: 25 }],
    ["What were the final scores?", { kind: "scores" }],
    ["scores last night", { kind: "scores" }],
  ])("understands %j", (question, intent) => expect(parseQuestion(question)).toEqual(intent));

  // An answer about points would be wrong for these, so it says it does not know.
  it.each(["Who had the most assists?", "Top scorers and rebounds", "Top scorers by minutes", "Will the Lakers win?", ""])(
    "does not guess at %j", (question) => expect(parseQuestion(question)).toBeNull());

  it("understands every example it offers", () => {
    for (const { question } of EXAMPLES) expect(parseQuestion(question), question).not.toBeNull();
  });
});

describe("rankScorers", () => {
  const line = (id: string, points: number, minutes: number, previousGames: number, previousPoints: number | null) =>
    ({ id, name: id, points, minutes, previousGames, previousPoints }) as PlayerLine;
  const games = [
    { id: "g1", players: [line("star", 32, 36, 10, 300), line("newcomer", 28, 30, 0, null)] },
    { id: "g2", players: [line("reserve", 20, 18, 10, 80), line("cold", 5, 29, 10, 200)] },
  ] as Game[];
  const ids = (rows: ReturnType<typeof rankScorers>) => rows.map((row) => row.id);

  it("orders by points, and keeps players without an average", () => {
    expect(ids(rankScorers(games, "points"))).toEqual(["star", "newcomer", "reserve", "cold"]);
  });

  it("orders by points above average, and leaves out players without one", () => {
    const rows = rankScorers(games, "relative");
    expect(ids(rows)).toEqual(["reserve", "star", "cold"]);
    expect(rows[0]).toMatchObject({ average: 8, delta: 12, gameId: "g2" });
  });

  it("reads under 30 minutes as fewer than 30", () => {
    expect(ids(rankScorers(games, "points", 30))).toEqual(["reserve", "cold"]);
  });

  it("stops at ten", () => {
    const many = [{ id: "g", players: Array.from({ length: 14 }, (_, index) => line(`p${index}`, index, 20, 1, 1)) }] as Game[];
    expect(rankScorers(many, "points")).toHaveLength(10);
  });
});
