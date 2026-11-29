// fake-indexeddb/auto must be imported before feed.ts so IDB is patched at module load
import "fake-indexeddb/auto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { API_SERVER } from "./config.js";
import { deleteItems, getItems, writeItem } from "./utils.js";

const FEED_HTML = `
  <button id="share-image-button"></button>
  <div id="create-post">
    <video id="player"></video>
    <canvas id="canvas"></canvas>
    <button id="capture-btn" type="button"></button>
    <div id="pick-image">
      <input type="file" id="image-picker">
    </div>
    <form>
      <input id="title" type="text">
      <div id="manual-location">
        <input id="location" type="text">
      </div>
      <button id="location-btn" type="button">Get Location</button>
      <div id="location-loader"></div>
      <button id="post-btn" type="submit">Post!</button>
      <button id="close-create-post-modal-btn" type="button">Close</button>
    </form>
  </div>
  <p id="feed-status" hidden></p>
  <div id="shared-moments"></div>
  <div id="confirmation-toast"><span id="toast-message"></span></div>
`;

let clearPostForm: () => void;
let showToast: (message: string) => void;
let loadDataAndUpdate: () => Promise<void>;
let openCreatePostModal: () => void;
let closeCreatePostModal: () => void;
let safeCardImageUrl: (image: unknown, pageOrigin?: string) => string | null;
let FALLBACK_POSTS: Array<{ title: string; location: string; image: string }>;

beforeAll(async () => {
  document.body.innerHTML = FEED_HTML;
  // Stub fetch before module import — loadDataAndUpdate() fires at module level
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
  const mod = await import("./feed.js");
  clearPostForm = (mod as any).clearPostForm;
  showToast = (mod as any).showToast;
  loadDataAndUpdate = (mod as any).loadDataAndUpdate;
  openCreatePostModal = (mod as any).openCreatePostModal;
  closeCreatePostModal = (mod as any).closeCreatePostModal;
  safeCardImageUrl = (mod as any).safeCardImageUrl;
  FALLBACK_POSTS = (mod as any).FALLBACK_POSTS;
  vi.unstubAllGlobals();
});

// Injects a File into the imagePicker and waits for the async change handler to set `picture`.
// Uses Object.defineProperty because jsdom does not expose DataTransfer as a global.
async function loadPicture(): Promise<void> {
  const picker = document.getElementById("image-picker") as HTMLInputElement;
  const file = new File(["x"], "photo.jpg", { type: "image/jpeg" });
  const fileList = Object.assign([file], { item: (i: number) => fileList[i] ?? null });
  Object.defineProperty(picker, "files", { get: () => fileList, configurable: true });
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => {
    expect(picker.getAttribute("data-image-ready")).toBe("true");
  });
}

// ─── clearPostForm ────────────────────────────────────────────────────────────

describe("clearPostForm", () => {
  beforeEach(() => {
    (document.getElementById("title") as HTMLInputElement).value = "My Vacation";
    (document.getElementById("location") as HTMLInputElement).value = "Paris, FR";
  });

  it("clears titleInput", () => {
    clearPostForm();
    expect((document.getElementById("title") as HTMLInputElement).value).toBe("");
  });

  it("clears locationInput", () => {
    clearPostForm();
    expect((document.getElementById("location") as HTMLInputElement).value).toBe("");
  });

  it("clears imagePicker", () => {
    clearPostForm();
    expect((document.getElementById("image-picker") as HTMLInputElement).value).toBe("");
  });

  it("resets picture — subsequent submit without a new image is rejected", async () => {
    await loadPicture();
    clearPostForm();

    // Refill text fields but do NOT pick a new image
    (document.getElementById("title") as HTMLInputElement).value = "Second Post";
    (document.getElementById("location") as HTMLInputElement).value = "Berlin, DE";

    let alerted = "";
    vi.stubGlobal("alert", (msg: string) => {
      alerted = msg;
    });
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 100));

    expect(alerted).toBe("Please capture or pick an image!");
    vi.unstubAllGlobals();
  });
});

// ─── Form submit — SW routing ─────────────────────────────────────────────────

describe("form submit — SW routing", () => {
  beforeEach(async () => {
    await loadPicture();
    (document.getElementById("title") as HTMLInputElement).value = "Test Post";
    (document.getElementById("location") as HTMLInputElement).value = "Tokyo, JP";
    document.getElementById("toast-message")!.textContent = "";
    document.getElementById("confirmation-toast")!.classList.remove("visible");
    (document.getElementById("create-post") as HTMLElement).style.display = "block";
    await deleteItems("sync-posts");
    vi.stubGlobal("alert", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(globalThis.navigator, "serviceWorker");
  });

  it("calls fetch (submitPost path) when no active SW registration", async () => {
    // jsdom has no serviceWorker by default → swReg is undefined → submitPost path
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 500));

    const postCall = fetchSpy.mock.calls.find(
      (c) => c[0] === "http://localhost:1340/posts" && c[1]?.method === "POST",
    );
    expect(postCall).toBeDefined();
    const body = postCall?.[1].body as FormData;
    expect(body.get("title")).toBe("Test Post");
    expect(body.get("location")).toBe("Tokyo, JP");
    expect(body.get("file")).toBeTruthy();
    expect(body.get("rawLocationLat")).toBe("0");
    expect(body.get("rawLocationLng")).toBe("0");
    expect(typeof body.get("id")).toBe("string");
    expect((document.getElementById("title") as HTMLInputElement).value).toBe("");
  });

  it("shows the API error when the upload is rejected", async () => {
    Object.defineProperty(globalThis.navigator, "serviceWorker", {
      value: {
        getRegistration: vi.fn().mockResolvedValue(undefined),
        addEventListener: vi.fn(),
      },
      configurable: true,
      writable: true,
    });
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "Only JPEG, PNG, and WebP images are allowed" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      expect(document.getElementById("toast-message")!.textContent).toBe(
        "Only JPEG, PNG, and WebP images are allowed",
      );
    });
    expect(document.getElementById("confirmation-toast")!.classList.contains("visible")).toBe(true);
    expect((document.getElementById("title") as HTMLInputElement).value).toBe("Test Post");
    expect((document.getElementById("location") as HTMLInputElement).value).toBe("Tokyo, JP");
    expect(document.getElementById("image-picker")!.getAttribute("data-image-ready")).toBe("true");
    const postsCalls = fetchSpy.mock.calls.filter(
      (call) => call[0] === "http://localhost:1340/posts" && call[1]?.method !== "POST",
    );
    expect(postsCalls).toHaveLength(0);
  });

  it("a 500 leaves the title filled and does not show the sync toast", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "Internal Server Error" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      expect(document.getElementById("toast-message")!.textContent).toBe("Internal Server Error");
    });
    expect(document.getElementById("confirmation-toast")!.classList.contains("visible")).toBe(true);
    expect(document.getElementById("toast-message")!.textContent).not.toBe(
      "Your Post was saved for syncing!",
    );
    expect((document.getElementById("title") as HTMLInputElement).value).toBe("Test Post");
    expect((document.getElementById("location") as HTMLInputElement).value).toBe("Tokyo, JP");
    expect(await getItems("sync-posts")).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 400));
    expect((document.getElementById("create-post") as HTMLElement).style.display).not.toBe("none");
  });

  it("a rejected fetch leaves the title filled and does not promise a later sync", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      expect(document.getElementById("toast-message")!.textContent).toBe(
        "Could not share that moment.",
      );
    });
    expect(document.getElementById("toast-message")!.textContent).not.toBe(
      "Your Post was saved for syncing!",
    );
    expect((document.getElementById("title") as HTMLInputElement).value).toBe("Test Post");
    expect((document.getElementById("location") as HTMLInputElement).value).toBe("Tokyo, JP");
    expect(document.getElementById("image-picker")!.getAttribute("data-image-ready")).toBe("true");
    expect(await getItems("sync-posts")).toHaveLength(0);
  });

  it("calls sync.register (SyncManager path) when SW is active", async () => {
    const registerSpy = vi.fn().mockResolvedValue(undefined);

    Object.defineProperty(globalThis.navigator, "serviceWorker", {
      value: {
        getRegistration: vi.fn().mockResolvedValue({ active: { state: "activated" } }),
        ready: Promise.resolve({ sync: { register: registerSpy } }),
        addEventListener: vi.fn(),
      },
      configurable: true,
      writable: true,
    });
    vi.stubGlobal("SyncManager", class {});

    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 500));

    expect(registerSpy).toHaveBeenCalledWith("sync-new-posts");
  });

  it("writes post record to sync-posts IDB store with correct title, location, and picture", async () => {
    await deleteItems("sync-posts");
    const registerSpy = vi.fn().mockResolvedValue(undefined);

    Object.defineProperty(globalThis.navigator, "serviceWorker", {
      value: {
        getRegistration: vi.fn().mockResolvedValue({ active: { state: "activated" } }),
        ready: Promise.resolve({ sync: { register: registerSpy } }),
        addEventListener: vi.fn(),
      },
      configurable: true,
      writable: true,
    });
    vi.stubGlobal("SyncManager", class {});

    (document.getElementById("title") as HTMLInputElement).value = "IDB Test Post";
    (document.getElementById("location") as HTMLInputElement).value = "Oslo, NO";

    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 500));

    const records = (await getItems("sync-posts")) as Array<{
      title: string;
      location: string;
      picture: unknown;
    }>;
    expect(records).toHaveLength(1);
    expect(records[0].title).toBe("IDB Test Post");
    expect(records[0].location).toBe("Oslo, NO");
    expect(records[0].picture).toBeDefined();
  });
});

// ─── showToast ────────────────────────────────────────────────────────────────

describe("showToast", () => {
  it("sets #toast-message text content", () => {
    showToast("Hello from test");
    expect(document.getElementById("toast-message")!.textContent).toBe("Hello from test");
  });

  it('adds the "visible" class to #confirmation-toast', () => {
    showToast("Visible now");
    expect(document.getElementById("confirmation-toast")!.classList.contains("visible")).toBe(true);
  });
});

// ─── loadDataAndUpdate ────────────────────────────────────────────────────────

describe("loadDataAndUpdate", () => {
  beforeEach(async () => {
    document.getElementById("shared-moments")!.innerHTML = "";
    await deleteItems("posts");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders cards from the API's JSON array", async () => {
    const data = [
      { image: "http://example.com/img.jpg", title: "Network Post", location: "London, UK" },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(data), { status: 200 })),
    );

    await loadDataAndUpdate();

    const cards = document.querySelectorAll("#shared-moments .shared-moment-card");
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain("Network Post");
    expect(cards[0].textContent).toContain("London, UK");
    expect(document.getElementById("feed-status")!.hidden).toBe(true);
  });

  it("renders cards from a successful network response", async () => {
    const data = {
      p1: { image: "http://example.com/img.jpg", title: "Network Post", location: "London, UK" },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(data), { status: 200 })),
    );

    await loadDataAndUpdate();

    const cards = document.querySelectorAll("#shared-moments .shared-moment-card");
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain("Network Post");
    expect(cards[0].textContent).toContain("London, UK");
    expect(document.getElementById("feed-status")!.hidden).toBe(true);
  });

  it("falls back to IDB cache when the network request fails", async () => {
    await writeItem("posts", {
      id: "c1",
      image: "http://example.com/cached.jpg",
      title: "Cached Post",
      location: "Berlin, DE",
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    await loadDataAndUpdate();

    const cards = document.querySelectorAll("#shared-moments .shared-moment-card");
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain("Cached Post");
    expect(document.getElementById("feed-status")!.hidden).toBe(true);
  });

  it("shows a friendly empty state when the live feed has no posts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({}), { status: 200 })),
    );

    await loadDataAndUpdate();

    expect(document.querySelectorAll("#shared-moments .shared-moment-card")).toHaveLength(0);
    const status = document.getElementById("feed-status")!;
    expect(status.hidden).toBe(false);
    expect(status.textContent).toMatch(/no moments yet/i);
    expect(status.dataset.kind).toBe("empty");
  });

  it("treats a null feed as empty and replaces the cache with that empty list", async () => {
    await writeItem("posts", {
      id: "old",
      image: "http://example.com/old.jpg",
      title: "Old Post",
      location: "Paris, FR",
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response("null", { status: 200, headers: { "Content-Type": "application/json" } }),
        ),
    );

    await loadDataAndUpdate();

    expect(document.querySelectorAll("#shared-moments .shared-moment-card")).toHaveLength(0);
    const status = document.getElementById("feed-status")!;
    expect(status.hidden).toBe(false);
    expect(status.textContent).toMatch(/no moments yet/i);
    expect(status.dataset.kind).toBe("empty");
    expect(status.textContent).not.toMatch(/unavailable/i);
    expect(await getItems("posts")).toEqual([]);
  });

  it("seeds the offline cache from a live feed and skips records without an id", async () => {
    await writeItem("posts", {
      id: "stale",
      image: "http://example.com/stale.jpg",
      title: "Stale Post",
      location: "Rome, IT",
    });
    const data = [
      { id: "p1", image: "http://example.com/a.jpg", title: "Kept", location: "London, UK" },
      { image: "http://example.com/b.jpg", title: "No id", location: "Paris, FR" },
      { id: "", image: "http://example.com/c.jpg", title: "Blank id", location: "Oslo, NO" },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(data), { status: 200 })),
    );

    await loadDataAndUpdate();

    const cards = document.querySelectorAll("#shared-moments .shared-moment-card");
    expect(cards).toHaveLength(3);
    expect(cards[0].textContent).toContain("Kept");
    const cached = (await getItems("posts")) as Array<{ id: string; title: string }>;
    expect(cached.map((post) => post.id)).toEqual(["p1"]);
    expect(cached[0].title).toBe("Kept");
  });

  it("keeps cached posts when a 200 body is not valid JSON", async () => {
    await writeItem("posts", {
      id: "c1",
      image: "http://example.com/cached.jpg",
      title: "Cached Post",
      location: "Berlin, DE",
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not-json", { status: 200 })));

    await loadDataAndUpdate();

    const cards = document.querySelectorAll("#shared-moments .shared-moment-card");
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain("Cached Post");
    expect((await getItems("posts")) as Array<{ id: string }>).toEqual([
      expect.objectContaining({ id: "c1", title: "Cached Post" }),
    ]);
  });

  it("shows sample moments and an error status when the live feed 404s and IDB is empty", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not found", { status: 404 })));

    await loadDataAndUpdate();

    const cards = document.querySelectorAll("#shared-moments .shared-moment-card");
    expect(cards).toHaveLength(FALLBACK_POSTS.length);
    expect(cards[0].textContent).toContain(FALLBACK_POSTS[0].title);
    const status = document.getElementById("feed-status")!;
    expect(status.hidden).toBe(false);
    expect(status.textContent).toMatch(/live feed is unavailable/i);
    expect(status.dataset.kind).toBe("error");
  });
});

describe("Get Location", () => {
  const LOOKUP_FAILED = "Couldn't look up that place. Enter it manually.";

  function stubGeolocation() {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (success: (pos: GeolocationPosition) => void) => {
          success({ coords: { latitude: 37.77, longitude: -122.42 } } as GeolocationPosition);
        },
      },
    });
  }

  beforeEach(() => {
    (document.getElementById("location") as HTMLInputElement).value = "";
    document.getElementById("toast-message")!.textContent = "";
    document.getElementById("confirmation-toast")!.classList.remove("visible");
    document.getElementById("manual-location")!.classList.remove("is-focused");
    stubGeolocation();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "geolocation");
  });

  async function clickGetLocation(): Promise<void> {
    document.getElementById("location-btn")!.click();
    await vi.waitFor(() => {
      expect((document.getElementById("location-btn") as HTMLElement).style.display).toBe("inline");
    });
  }

  it("fills the field from a successful Nominatim response", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ address: { city: "San Francisco", state: "California" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
    );

    await clickGetLocation();

    expect((document.getElementById("location") as HTMLInputElement).value).toBe(
      "San Francisco, California",
    );
    expect(document.getElementById("toast-message")!.textContent).toBe("");
    expect(document.getElementById("manual-location")!.classList.contains("is-focused")).toBe(
      false,
    );
  });

  it("toasts when Nominatim responds with a non-OK status and leaves the field empty", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 503 })));

    await clickGetLocation();

    expect((document.getElementById("location") as HTMLInputElement).value).toBe("");
    expect(document.getElementById("toast-message")!.textContent).toBe(LOOKUP_FAILED);
    expect(document.getElementById("confirmation-toast")!.classList.contains("visible")).toBe(true);
  });

  it("toasts when the Nominatim request fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    await clickGetLocation();

    expect((document.getElementById("location") as HTMLInputElement).value).toBe("");
    expect(document.getElementById("toast-message")!.textContent).toBe(LOOKUP_FAILED);
  });
});

describe("card image backgrounds", () => {
  const pageOrigin = "http://127.0.0.1:1338";

  it("allows https URLs, same-origin paths, and uploads on the API origin", () => {
    expect(safeCardImageUrl("https://cdn.example/a.jpg", pageOrigin)).toBe(
      "https://cdn.example/a.jpg",
    );
    expect(safeCardImageUrl("/src/images/sf-boat.jpg", pageOrigin)).toBe(
      `${pageOrigin}/src/images/sf-boat.jpg`,
    );
    expect(safeCardImageUrl(`${API_SERVER}/uploads/pic.jpg`, pageOrigin)).toBe(
      `${API_SERVER}/uploads/pic.jpg`,
    );
  });

  it("rejects other schemes, other http origins, and CSS breakouts", () => {
    expect(safeCardImageUrl("javascript:alert(1)", pageOrigin)).toBeNull();
    expect(safeCardImageUrl("http://evil.example/a.jpg", pageOrigin)).toBeNull();
    expect(safeCardImageUrl("//evil.example/a.jpg", pageOrigin)).toBeNull();
    expect(safeCardImageUrl("/\\evil.com", pageOrigin)).toBeNull();
    expect(safeCardImageUrl("data:text/html,hi", pageOrigin)).toBeNull();
    expect(safeCardImageUrl('https://cdn.example/a.jpg");x', pageOrigin)).toBeNull();
  });

  it("paints a card background only for a safe image URL", async () => {
    const data = [
      { image: "http://evil.example/a.jpg", title: "Bad", location: "X" },
      { image: "/src/images/sf-boat.jpg", title: "Good", location: "Y" },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(data), { status: 200 })),
    );

    await loadDataAndUpdate();

    const areas = document.querySelectorAll<HTMLElement>(".card-image-area");
    expect(areas[0].style.backgroundImage).toBe("");
    expect(areas[1].style.backgroundImage).toContain("/src/images/sf-boat.jpg");
    vi.unstubAllGlobals();
  });
});

describe("camera capture", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearPostForm();
    const video = document.getElementById("player") as HTMLVideoElement;
    video.srcObject = null;
    video.style.display = "";
    (document.getElementById("canvas") as HTMLCanvasElement).style.display = "";
    (document.getElementById("capture-btn") as HTMLButtonElement).style.display = "";
  });

  function stubCamera(width: number, height: number) {
    const video = document.getElementById("player") as HTMLVideoElement;
    Object.defineProperty(video, "videoWidth", { configurable: true, get: () => width });
    Object.defineProperty(video, "videoHeight", { configurable: true, get: () => height });
    const stop = vi.fn();
    video.srcObject = { getVideoTracks: () => [{ stop }] } as unknown as MediaStream;
    return { video, stop };
  }

  it("does not draw or stop the camera when no frame is available yet", () => {
    const { video, stop } = stubCamera(0, 480);
    const canvas = document.getElementById("canvas") as HTMLCanvasElement;
    const drawImage = vi.fn();
    vi.spyOn(canvas, "getContext").mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(canvas, "toDataURL").mockReturnValue("data:image/png;base64,YQ==");

    video.style.display = "block";
    (document.getElementById("capture-btn") as HTMLButtonElement).style.display = "inline";

    document.getElementById("capture-btn")!.click();

    expect(drawImage).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(video.style.display).toBe("block");
    expect((document.getElementById("capture-btn") as HTMLButtonElement).style.display).toBe(
      "inline",
    );
    expect(document.getElementById("image-picker")!.hasAttribute("data-image-ready")).toBe(false);
  });

  it("draws the current frame at the canvas width and then stops the camera", () => {
    const { video, stop } = stubCamera(640, 480);
    const canvas = document.getElementById("canvas") as HTMLCanvasElement;
    canvas.width = 320;
    const drawImage = vi.fn();
    vi.spyOn(canvas, "getContext").mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(canvas, "toDataURL").mockReturnValue("data:image/png;base64,YQ==");

    document.getElementById("capture-btn")!.click();

    expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 320, 240);
    expect(stop).toHaveBeenCalledOnce();
    expect(video.style.display).toBe("none");
    expect(document.getElementById("image-picker")!.getAttribute("data-image-ready")).toBe("true");
  });
});

describe("picked image is ready before Post", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearPostForm();
  });

  function delayToBlob() {
    const releases: Array<(blob: Blob | null) => void> = [];
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 8, height: 8 }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => {
      if (callback) releases.push(callback);
    });
    return releases;
  }

  function pickFile(name: string) {
    const picker = document.getElementById("image-picker") as HTMLInputElement;
    const file = new File([name], name, { type: "image/jpeg" });
    const fileList = Object.assign([file], { item: (i: number) => fileList[i] ?? null });
    Object.defineProperty(picker, "files", { configurable: true, get: () => fileList });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  }

  it("posts the oriented file when Post is clicked before toBlob finishes", async () => {
    const releases = delayToBlob();
    pickFile("photo.jpg");

    (document.getElementById("title") as HTMLInputElement).value = "Fast Post";
    (document.getElementById("location") as HTMLInputElement).value = "Lisbon, PT";
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);

    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(releases).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(alertSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    releases[0](new Blob(["oriented"], { type: "image/jpeg" }));

    await vi.waitFor(() => {
      expect(fetchSpy.mock.calls.some((call) => call[1]?.method === "POST")).toBe(true);
    });
    const post = fetchSpy.mock.calls.find((call) => call[1]?.method === "POST");
    const body = post?.[1].body as FormData;
    const file = body.get("file");
    expect(file).toBeInstanceOf(Blob);
    expect(await (file as Blob).text()).toBe("oriented");
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("keeps the newest file when an earlier toBlob finishes last", async () => {
    const releases = delayToBlob();
    pickFile("first.jpg");
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    pickFile("second.jpg");
    await vi.waitFor(() => expect(releases).toHaveLength(2));

    releases[1](new Blob(["second"], { type: "image/jpeg" }));
    releases[0](new Blob(["first"], { type: "image/jpeg" }));
    await vi.waitFor(() => {
      expect(document.getElementById("image-picker")!.getAttribute("data-image-ready")).toBe(
        "true",
      );
    });

    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("alert", vi.fn());
    (document.getElementById("title") as HTMLInputElement).value = "Latest";
    (document.getElementById("location") as HTMLInputElement).value = "Porto, PT";
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      expect(fetchSpy.mock.calls.some((call) => call[1]?.method === "POST")).toBe(true);
    });
    const post = fetchSpy.mock.calls.find((call) => call[1]?.method === "POST");
    const body = post?.[1].body as FormData;
    const file = body.get("file");
    expect(file).toBeInstanceOf(Blob);
    expect(await (file as Blob).text()).toBe("second");
  });
});

describe("create-post modal", () => {
  it("shows #create-post on open and sets display:none after close", async () => {
    const modal = document.getElementById("create-post") as HTMLDivElement;
    modal.style.display = "none";
    modal.style.transition = "none";

    openCreatePostModal();
    expect(modal.style.display).toBe("block");
    await new Promise((r) => setTimeout(r, 5));
    expect(modal.style.transform).toMatch(/translateY\(0(px)?\)/);

    closeCreatePostModal();
    expect(modal.style.transform).toMatch(/translateY\(100vh\)/);
    await new Promise((r) => setTimeout(r, 400));
    expect(modal.style.display).toBe("none");
  });
});
