// Centralized frontend configuration, resolved from Vite environment variables
// (VITE_*) at build time. The VAPID public key is not a secret. Posts and push
// subscriptions both go to one API. The default is the in-repo server
// (`pnpm serve:api`, port 1340).

const env = import.meta.env;

const stripTrailingSlash = (url: string): string => url.replace(/\/+$/, "");

// Use `||` (not `??`) so a blank value in `.env` falls back to the default
// rather than producing an empty key or URL.
export const VAPID_PUBLIC_KEY =
  env.VITE_VAPID_PUBLIC_KEY ||
  "BH1lo34DNnIy__lc7nzIMyDr2tBmGqqoRThEoRzoj2GehQ8Yg4_X2JvkHfX06Vbqxjys6I0fz2mGLu2nkC45S5o";

export const API_SERVER = stripTrailingSlash(env.VITE_API_SERVER || "http://localhost:1340");

export const POSTS_URL = `${API_SERVER}/posts`;
export const SUBSCRIPTIONS_URL = `${API_SERVER}/subscriptions`;
export const STORE_POST_DATA_URL = POSTS_URL;
