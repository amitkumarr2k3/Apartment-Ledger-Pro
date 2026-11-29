import { describe, expect, it } from "vitest";
import { restoreChatMessages, selectCompletedPeriodIndices } from "./portal-shell";

describe("Munshi local chat cache", () => {
  it("restores valid messages after navigation", () => {
    const restored = restoreChatMessages(JSON.stringify([{ role: "user", text: "What is net surplus?" }, { role: "bot", text: "Income less expense." }]));
    expect(restored).toEqual([{ role: "user", text: "What is net surplus?" }, { role: "bot", text: "Income less expense." }]);
  });

  it("drops malformed entries and handles corrupted storage", () => {
    expect(restoreChatMessages("not json")).toBeNull();
    expect(restoreChatMessages(JSON.stringify([{ role: "bad", text: "x" }, null, { role: "bot", text: "valid" }])))
      .toEqual([{ role: "bot", text: "valid" }]);
  });

  it("limits cache growth to the latest 100 messages", () => {
    const messages = Array.from({ length: 110 }, (_, index) => ({ role: "user", text: String(index) }));
    const restored = restoreChatMessages(JSON.stringify(messages));
    expect(restored).toHaveLength(100);
    expect(restored?.[0].text).toBe("10");
  });
});

describe("completed resident period selection", () => {
  const labels = ["Sep '26", "Oct '26", "Nov '26", "Dec '26"];
  const reference = new Date(2026, 9, 1);

  it("excludes the current and future months from all-months", () => {
    expect(selectCompletedPeriodIndices("all-months", labels, reference)).toEqual([0, 1]);
  });

  it("excludes the current month from previous FY and rolling selections", () => {
    expect(selectCompletedPeriodIndices("range-12m", labels, reference)).toEqual([0, 1]);
    expect(selectCompletedPeriodIndices("fy", labels, reference)).toEqual([0, 1]);
  });

  it("excludes months before complete records began", () => {
    expect(selectCompletedPeriodIndices("all-months", ["Apr '25", "Sep '25", "Oct '25"], reference)).toEqual([2]);
  });
});
