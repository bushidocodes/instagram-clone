import { describe, expect, it } from "vitest";
import { DEFAULT_PORT } from "../../server/config.js";
import { API_SERVER, POSTS_URL, STORE_POST_DATA_URL, SUBSCRIPTIONS_URL } from "./config.js";

describe("API endpoints", () => {
  it("points posts and subscriptions at one local API", () => {
    expect(API_SERVER).toBe(`http://localhost:${DEFAULT_PORT}`);
    expect(DEFAULT_PORT).not.toBe(1337);
    expect(DEFAULT_PORT).not.toBe(1338);
    expect(POSTS_URL).toBe(`${API_SERVER}/posts`);
    expect(STORE_POST_DATA_URL).toBe(POSTS_URL);
    expect(SUBSCRIPTIONS_URL).toBe(`${API_SERVER}/subscriptions`);
  });
});
