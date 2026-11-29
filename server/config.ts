/** Default API port. Avoids 1337 (other local apps) and 1338 (this app's Vite server). */
export const DEFAULT_PORT = 1340;

/**
 * Same public key the client uses when `VITE_VAPID_PUBLIC_KEY` is unset.
 * The private key is never given a default — without `VAPID_PRIVATE_KEY`,
 * posts are saved and push is skipped.
 */
export const DEFAULT_VAPID_PUBLIC_KEY =
  "BH1lo34DNnIy__lc7nzIMyDr2tBmGqqoRThEoRzoj2GehQ8Yg4_X2JvkHfX06Vbqxjys6I0fz2mGLu2nkC45S5o";
