/**
 * Path a notification click is allowed to open.
 * Only a same-origin path is accepted. Absolute URLs, protocol-relative URLs,
 * and paths that parse onto another origin (a backslash is one way) become "/".
 */
export function notificationOpenPath(openUrl: unknown, origin: string): string {
  if (typeof openUrl !== "string" || !openUrl.startsWith("/") || openUrl.startsWith("//")) {
    return "/";
  }
  if (openUrl.includes("\\") || hasControlChar(openUrl)) {
    return "/";
  }
  try {
    const url = new URL(openUrl, origin);
    if (url.origin !== origin) return "/";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}
