import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  configurePushSub,
  savePushSubscription,
  shouldShowEnableNotifications,
  updateNotificationButtonVisibility,
} from "./app.js";
import { SUBSCRIPTIONS_URL } from "./config.js";

describe("shouldShowEnableNotifications", () => {
  it("is false when the Notification API is missing", () => {
    expect(shouldShowEnableNotifications(undefined)).toBe(false);
  });

  it("is true when permission is default or denied", () => {
    expect(shouldShowEnableNotifications({ permission: "default" })).toBe(true);
    expect(shouldShowEnableNotifications({ permission: "denied" })).toBe(true);
  });

  it("is false once permission has been granted", () => {
    expect(shouldShowEnableNotifications({ permission: "granted" })).toBe(false);
  });
});

describe("updateNotificationButtonVisibility", () => {
  it("shows buttons when the API is supported and permission is not granted", () => {
    const btn = document.createElement("button");
    btn.style.display = "none";
    updateNotificationButtonVisibility([btn], { permission: "denied" });
    expect(btn.style.display).toBe("inline-block");
  });

  it("hides buttons after permission is granted", () => {
    const btn = document.createElement("button");
    btn.style.display = "inline-block";
    updateNotificationButtonVisibility([btn], { permission: "granted" });
    expect(btn.style.display).toBe("none");
  });
});

function installPushManager(pushManager: {
  getSubscription: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
}) {
  const showNotification = vi.fn();
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      ready: Promise.resolve({ pushManager, showNotification }),
      addEventListener: vi.fn(),
      register: vi.fn(),
    },
  });
  return { showNotification };
}

describe("configurePushSub", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, "serviceWorker");
  });

  it("POSTs an existing subscription instead of returning", async () => {
    const existing = {
      endpoint: "https://push.example/existing",
      keys: { auth: "authkey", p256dh: "p256dhkey" },
    };
    const subscribe = vi.fn();
    installPushManager({
      getSubscription: vi.fn().mockResolvedValue(existing),
      subscribe,
    });
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchImpl);

    await configurePushSub();

    expect(subscribe).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledWith(
      SUBSCRIPTIONS_URL,
      expect.objectContaining({ method: "POST", body: JSON.stringify(existing) }),
    );
  });

  it("subscribes and POSTs when no subscription exists yet", async () => {
    const created = {
      endpoint: "https://push.example/new",
      keys: { auth: "authkey", p256dh: "p256dhkey" },
    };
    const subscribe = vi.fn().mockResolvedValue(created);
    installPushManager({
      getSubscription: vi.fn().mockResolvedValue(null),
      subscribe,
    });
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchImpl);

    await configurePushSub();

    expect(subscribe).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledWith(
      SUBSCRIPTIONS_URL,
      expect.objectContaining({ method: "POST", body: JSON.stringify(created) }),
    );
  });

  it("throws when the subscription POST fails", async () => {
    installPushManager({
      getSubscription: vi.fn().mockResolvedValue({
        endpoint: "https://push.example/existing",
        keys: { auth: "authkey", p256dh: "p256dhkey" },
      }),
      subscribe: vi.fn(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "Invalid subscription" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    await expect(configurePushSub()).rejects.toThrow("Invalid subscription");
  });
});

describe("savePushSubscription", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, "serviceWorker");
    document.getElementById("confirmation-toast")?.remove();
    document.getElementById("toast-message")?.remove();
  });

  it("hides the button only after the subscription POST succeeds", async () => {
    const btn = document.createElement("button");
    btn.style.display = "inline-block";
    const { showNotification } = installPushManager({
      getSubscription: vi.fn().mockResolvedValue({
        endpoint: "https://push.example/existing",
        keys: { auth: "authkey", p256dh: "p256dhkey" },
      }),
      subscribe: vi.fn(),
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 201 })));

    await savePushSubscription([btn], { confirm: true });

    expect(btn.style.display).toBe("none");
    expect(showNotification).toHaveBeenCalled();
  });

  it("keeps the button and surfaces the error when the POST fails", async () => {
    const btn = document.createElement("button");
    btn.style.display = "inline-block";
    installPushManager({
      getSubscription: vi.fn().mockResolvedValue({
        endpoint: "https://push.example/existing",
        keys: { auth: "authkey", p256dh: "p256dhkey" },
      }),
      subscribe: vi.fn(),
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 500 })));
    const alerted: string[] = [];
    vi.stubGlobal("alert", (message: string) => {
      alerted.push(message);
    });

    await savePushSubscription([btn], { confirm: true });

    expect(btn.style.display).toBe("inline-block");
    expect(alerted).toEqual(["Could not save the notification subscription"]);
  });

  it("shows the failure in the toast when the page has one", async () => {
    const toast = document.createElement("div");
    toast.id = "confirmation-toast";
    const message = document.createElement("span");
    message.id = "toast-message";
    toast.appendChild(message);
    document.body.appendChild(toast);
    const btn = document.createElement("button");
    btn.style.display = "inline-block";
    installPushManager({
      getSubscription: vi.fn().mockResolvedValue(null),
      subscribe: vi.fn().mockResolvedValue({
        endpoint: "https://push.example/new",
        keys: { auth: "authkey", p256dh: "p256dhkey" },
      }),
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    const alerted: string[] = [];
    vi.stubGlobal("alert", (text: string) => {
      alerted.push(text);
    });

    await savePushSubscription([btn]);

    expect(btn.style.display).toBe("inline-block");
    expect(message.textContent).toBe("Could not save the notification subscription");
    expect(toast.classList.contains("visible")).toBe(true);
    expect(alerted).toEqual([]);
  });
});
