/** Accept an https push subscription and keep only the endpoint and keys. */

export interface StoredSubscription {
  endpoint: string;
  keys: { auth: string; p256dh: string };
}

function isPushKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 200 &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}

export function normalizeSubscription(body: unknown): StoredSubscription | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as { endpoint?: unknown; keys?: unknown };
  const { endpoint } = record;
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const keys = record.keys;
  if (!keys || typeof keys !== "object" || Array.isArray(keys)) return null;
  const pair = keys as { auth?: unknown; p256dh?: unknown };
  if (!isPushKey(pair.auth) || !isPushKey(pair.p256dh)) return null;
  return { endpoint, keys: { auth: pair.auth, p256dh: pair.p256dh } };
}
