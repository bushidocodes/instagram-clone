import { describe, expect, it } from "vitest";
import { FIREBASE_FUNCTIONS_URL, SUBSCRIPTIONS_URL } from "./config.js";

describe("subscription endpoint", () => {
  it("sends push subscriptions to the saveSubscription function", () => {
    expect(SUBSCRIPTIONS_URL).toBe(`${FIREBASE_FUNCTIONS_URL}/saveSubscription`);
  });
});
