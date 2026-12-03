/**
 * Web Push fan-out. One bad subscription (missing keys, or a send that rejects)
 * must not stop the others, and must not fail the post that was already saved.
 */

import * as webpush from "web-push";
import { DEFAULT_VAPID_PUBLIC_KEY } from "./config.ts";

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { auth: string; p256dh: string };
}

export type SendNotification = (
  subscription: PushSubscriptionRecord,
  payload: string,
) => Promise<unknown>;

export const PUSH_PAYLOAD = JSON.stringify({
  title: "New Post",
  content: "New Post added!",
  openUrl: "/",
});

export async function notifySubscribers(
  subscriptions: readonly unknown[],
  sendNotification: SendNotification,
): Promise<void> {
  const deliveries: Promise<unknown>[] = [];
  for (const sub of subscriptions) {
    try {
      const record = sub as {
        endpoint?: unknown;
        keys?: { auth?: unknown; p256dh?: unknown };
      } | null;
      const endpoint = record?.endpoint;
      const auth = record?.keys?.auth;
      const p256dh = record?.keys?.p256dh;
      if (typeof endpoint !== "string" || typeof auth !== "string" || typeof p256dh !== "string") {
        continue;
      }
      if (auth.length === 0 || p256dh.length === 0) continue;
      const subscription: PushSubscriptionRecord = { endpoint, keys: { auth, p256dh } };
      deliveries.push(
        Promise.resolve(sendNotification(subscription, PUSH_PAYLOAD)).catch((err) => {
          console.error("Push notification failed", err);
        }),
      );
    } catch (err) {
      console.error("Skipping invalid subscription", err);
    }
  }
  await Promise.all(deliveries);
}

/**
 * Turn on Web Push when `VAPID_PRIVATE_KEY` is set and the key pair is usable.
 * A missing or invalid key disables fan-out; it does not stop the process.
 */
export function createPushSender(): { enabled: boolean; sendNotification: SendNotification } {
  const sendNotification: SendNotification = (subscription, payload) =>
    webpush.sendNotification(subscription, payload);

  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!privateKey) return { enabled: false, sendNotification };

  try {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || "mailto:bushidocodes@gmail.com",
      process.env.VAPID_PUBLIC_KEY || DEFAULT_VAPID_PUBLIC_KEY,
      privateKey,
    );
    return { enabled: true, sendNotification };
  } catch (err) {
    console.error("Web Push is disabled because VAPID details are invalid", err);
    return { enabled: false, sendNotification };
  }
}
