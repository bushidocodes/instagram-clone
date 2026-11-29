import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";

describe("cloud functions module", () => {
  it("loads without a service-account key file and exports both endpoints", async () => {
    assert.equal(fs.existsSync(new URL("./pwagram-fb-key.json", import.meta.url)), false);
    const mod = await import("./index.js");
    assert.equal(typeof mod.storePostData, "function");
    assert.equal(typeof mod.saveSubscription, "function");

    const response = {
      statusCode: 200,
      body: undefined,
      headers: {},
      set(name, value) {
        this.headers[name.toLowerCase()] = value;
        return this;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
      send(payload) {
        this.body = payload;
        return this;
      },
    };
    await mod.storePostData({ method: "GET", headers: {} }, response);
    assert.equal(response.statusCode, 405);
    assert.deepEqual(response.body, { error: "Method not allowed" });
  });
});
