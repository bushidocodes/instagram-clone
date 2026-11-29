import "../css/main.css";
import { SUBSCRIPTIONS_URL, VAPID_PUBLIC_KEY } from "./config.js";
import { urlBase64ToUint8Array } from "./utils.js";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

declare global {
  interface Window {
    deferredPrompt: BeforeInstallPromptEvent | null;
  }
}

window.deferredPrompt = null;

// ── Mobile drawer toggle ─────────────────────────────────────────────────────
const menuBtn = document.querySelector<HTMLButtonElement>("#menu-btn");
const drawer = document.querySelector<HTMLDivElement>("#drawer");
const drawerOverlay = document.querySelector<HTMLDivElement>("#drawer-overlay");

if (menuBtn && drawer && drawerOverlay) {
  menuBtn.addEventListener("click", () => {
    const isHidden = drawer.classList.toggle("hidden");
    drawer.setAttribute("aria-hidden", String(isHidden));
  });
  drawerOverlay.addEventListener("click", () => {
    drawer.classList.add("hidden");
    drawer.setAttribute("aria-hidden", "true");
  });
}

// ── Notification helpers ─────────────────────────────────────────────────────
const enableNotificationsButtons =
  document.querySelectorAll<HTMLButtonElement>(".enable-notifications");

async function displayConfirmNotification() {
  const title = "Successfully subscribed";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const options: any = {
    body: "Awesome!",
    icon: "/src/images/icons/app-icon-96x96.png",
    image: "/src/images/sf-boat.jpg",
    dir: "ltr",
    lang: "en-US",
    vibrate: [100, 50, 200],
    badge: "/src/images/icons/app-icon-96x96.png",
    tag: "confirm-notification",
    renotify: true,
    actions: [
      {
        action: "confirm",
        title: "Okay",
        icon: "/src/images/icons/app-icon-96x96.png",
      },
      {
        action: "cancel",
        title: "Cancel",
        icon: "/src/images/icons/app-icon-96x96.png",
      },
    ],
  };
  if ("serviceWorker" in navigator) {
    const sw = await navigator.serviceWorker.ready;
    sw.showNotification(title, options);
  } else {
    new Notification(title, options);
  }
}

function showNotificationError(error: unknown): void {
  const message =
    error instanceof Error && error.message ? error.message : "Could not enable notifications";
  const toast = document.querySelector<HTMLDivElement>("#confirmation-toast");
  const msg = document.querySelector<HTMLSpanElement>("#toast-message");
  if (toast && msg) {
    msg.textContent = message;
    toast.classList.add("visible");
    window.setTimeout(() => toast.classList.remove("visible"), 3000);
    return;
  }
  alert(message);
}

function revealNotificationButtons(
  buttons: ArrayLike<HTMLElement> = enableNotificationsButtons,
): void {
  Array.from(buttons).forEach((btn) => {
    btn.style.display = "inline-block";
  });
}

function hideNotificationButtons(
  buttons: ArrayLike<HTMLElement> = enableNotificationsButtons,
): void {
  Array.from(buttons).forEach((btn) => {
    btn.style.display = "none";
  });
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === "string" && body.error.trim()) return body.error;
  } catch {
    // The response was not JSON.
  }
  return fallback;
}

/** Subscribe when needed, then POST that subscription. Throws if the save does not succeed. */
export async function configurePushSub(): Promise<void> {
  if (!("serviceWorker" in navigator) || !navigator.serviceWorker) {
    throw new Error("Service workers are unavailable, so notifications could not be enabled");
  }
  const sw = await navigator.serviceWorker.ready;
  let subscription = await sw.pushManager.getSubscription();
  if (!subscription) {
    subscription = await sw.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY).buffer as ArrayBuffer,
    });
  }
  const res = await fetch(SUBSCRIPTIONS_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(subscription),
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Could not save the notification subscription"));
  }
}

/**
 * Hide the enable button only after the subscription POST succeeds.
 * `confirm` is for a click. A reload retries the save without a new banner.
 */
export async function savePushSubscription(
  buttons: ArrayLike<HTMLElement> = enableNotificationsButtons,
  options?: { confirm?: boolean },
): Promise<void> {
  try {
    await configurePushSub();
  } catch (error) {
    revealNotificationButtons(buttons);
    showNotificationError(error);
    return;
  }
  hideNotificationButtons(buttons);
  if (!options?.confirm) return;
  try {
    await displayConfirmNotification();
  } catch {
    // The subscription is already saved. The confirm banner is optional.
  }
}

/** Show the button when the Notification API exists and permission is not yet granted. */
export function shouldShowEnableNotifications(
  notification: { permission: NotificationPermission } | undefined,
): boolean {
  return Boolean(notification) && notification!.permission !== "granted";
}

export function updateNotificationButtonVisibility(
  buttons: ArrayLike<HTMLElement> = enableNotificationsButtons,
  notification: { permission: NotificationPermission } | undefined = typeof Notification ===
  "undefined"
    ? undefined
    : Notification,
): void {
  const display = shouldShowEnableNotifications(notification) ? "inline-block" : "none";
  Array.from(buttons).forEach((btn) => {
    btn.style.display = display;
  });
}

async function askForNotificationPermission() {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    updateNotificationButtonVisibility();
    return;
  }
  await savePushSubscription(enableNotificationsButtons, { confirm: true });
}

if ("Notification" in window) {
  enableNotificationsButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      void askForNotificationPermission();
    });
  });
  if (Notification.permission === "granted") {
    // Stay visible until the POST succeeds. A granted permission is not a saved subscription.
    revealNotificationButtons();
    void savePushSubscription();
  } else {
    updateNotificationButtonVisibility();
  }
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    window.deferredPrompt = event as BeforeInstallPromptEvent;
    return false;
  });

  if ("SyncManager" in window) {
    navigator.serviceWorker.ready
      .then((sw) =>
        (sw as unknown as { sync: { register(tag: string): Promise<void> } }).sync.register(
          "sync-new-posts",
        ),
      )
      .catch(() => {});
  }
}
