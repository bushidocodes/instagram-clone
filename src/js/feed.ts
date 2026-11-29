import { API_SERVER, POSTS_URL, STORE_POST_DATA_URL } from "./config.js";
import { dataURItoBlob, getItems, replaceItems, writeItem } from "./utils.js";

declare global {
  interface Window {
    SyncManager?: unknown;
  }
}

export function showToast(message: string): void {
  const toast = document.querySelector<HTMLDivElement>("#confirmation-toast")!;
  const msg = document.querySelector<HTMLSpanElement>("#toast-message")!;
  msg.textContent = message;
  toast.classList.add("visible");
  setTimeout(() => toast.classList.remove("visible"), 3000);
}

const shareImageButton = document.querySelector("#share-image-button") as HTMLButtonElement;
const createPostArea = document.querySelector("#create-post") as HTMLDivElement;
const closeCreatePostModalButton = document.querySelector(
  "#close-create-post-modal-btn",
) as HTMLButtonElement;
const sharedMomentsArea = document.querySelector("#shared-moments") as HTMLDivElement;
const form = document.querySelector("form") as HTMLFormElement;
const titleInput = document.querySelector("#title") as HTMLInputElement;
const locationInput = document.querySelector("#location") as HTMLInputElement;
const videoPlayer = document.querySelector("#player") as HTMLVideoElement;
const canvasElement = document.querySelector("#canvas") as HTMLCanvasElement;
const captureButton = document.querySelector("#capture-btn") as HTMLButtonElement;
const imagePicker = document.querySelector("#image-picker") as HTMLInputElement;
const imagePickerArea = document.querySelector("#pick-image") as HTMLDivElement;

function markImageReady(ready: boolean): void {
  if (ready) imagePicker.setAttribute("data-image-ready", "true");
  else imagePicker.removeAttribute("data-image-ready");
}

let picture: Blob | undefined;
let pictureToken = 0;
let pictureReady: Promise<void> = Promise.resolve();

function settlePicture(token: number, next: Blob | undefined): void {
  if (token !== pictureToken) return;
  picture = next;
  markImageReady(Boolean(next));
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality);
  });
}

async function waitForChosenPicture(): Promise<void> {
  let pending: Promise<void>;
  do {
    pending = pictureReady;
    await pending;
  } while (pending !== pictureReady);
}

const locationButton = document.querySelector("#location-btn") as HTMLButtonElement;
const locationLoader = document.querySelector("#location-loader") as HTMLDivElement;
let fetchedLocation = { lat: 0, lng: 0 };
const LOCATION_LOOKUP_FAILED = "Couldn't look up that place. Enter it manually.";

locationButton.addEventListener("click", () => {
  if (!("geolocation" in navigator)) return;

  locationButton.style.display = "none";
  locationLoader.style.display = "block";

  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      fetchedLocation = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
      };
      try {
        const res = await fetch(
          `https://nominatim.openstreetmap.org/reverse?format=json&lat=${fetchedLocation.lat}&lon=${fetchedLocation.lng}`,
          { headers: { "Accept-Language": navigator.language || "en" } },
        );
        if (!res.ok) {
          showToast(LOCATION_LOOKUP_FAILED);
        } else {
          const data = await res.json();
          const addr = data.address || {};
          const place = addr.city || addr.town || addr.village || addr.suburb || addr.county || "";
          const region = addr.state || addr.country || "";
          locationInput.value = [place, region].filter(Boolean).join(", ");
        }
      } catch {
        showToast(LOCATION_LOOKUP_FAILED);
      }
      locationButton.style.display = "inline";
      locationLoader.style.display = "none";
    },
    () => {
      locationButton.style.display = "inline";
      locationLoader.style.display = "none";
      alert("Failed to fetch location. Please enter manually!");
      fetchedLocation = { lat: 0, lng: 0 };
    },
    { timeout: 10000 },
  );
});

function initializeLocation() {
  if (!("geolocation" in navigator)) {
    locationButton.style.display = "none";
  }
}

async function initializeMedia() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    videoPlayer.srcObject = stream;
    videoPlayer.style.display = "block";
  } catch {
    imagePickerArea.style.display = "block";
  }
}

captureButton.addEventListener("click", () => {
  // videoWidth stays 0 until a frame arrives. Dividing by it makes the draw
  // height Infinity, and the camera tracks used to stop only after that draw.
  if (!videoPlayer.videoWidth) return;

  canvasElement.style.display = "block";
  videoPlayer.style.display = "none";
  captureButton.style.display = "none";
  const context = canvasElement.getContext("2d")!;
  context.drawImage(
    videoPlayer,
    0,
    0,
    canvasElement.width,
    videoPlayer.videoHeight / (videoPlayer.videoWidth / canvasElement.width),
  );
  (videoPlayer.srcObject as MediaStream).getVideoTracks().forEach((track) => track.stop());
  const token = ++pictureToken;
  pictureReady = Promise.resolve();
  settlePicture(token, dataURItoBlob(canvasElement.toDataURL()));
});

imagePicker.addEventListener("change", (event) => {
  const file = (event.target as HTMLInputElement).files?.[0];
  const token = ++pictureToken;
  picture = undefined;
  markImageReady(false);
  if (!file) {
    pictureReady = Promise.resolve();
    return;
  }

  // CSS background-image ignores EXIF orientation, so bake the rotation into
  // the pixels now by drawing through a canvas with imageOrientation applied.
  // toBlob is async — Post waits on pictureReady instead of reading `picture` early.
  pictureReady = (async () => {
    let next: Blob | undefined;
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      const offscreen = document.createElement("canvas");
      offscreen.width = bitmap.width;
      offscreen.height = bitmap.height;
      offscreen.getContext("2d")!.drawImage(bitmap, 0, 0);
      next = (await canvasToBlob(offscreen, file.type || "image/jpeg", 0.92)) ?? undefined;
    } catch {
      next = file;
    }
    settlePicture(token, next);
  })();
});

let closeHideTimer: number | undefined;

export function openCreatePostModal() {
  if (closeHideTimer !== undefined) {
    window.clearTimeout(closeHideTimer);
    closeHideTimer = undefined;
  }
  createPostArea.style.display = "block";
  // Wait a frame so the display change is applied before the slide-up starts.
  setTimeout(() => {
    createPostArea.style.transform = "translateY(0)";
  }, 1);
  initializeMedia();
  initializeLocation();
  if (window.deferredPrompt) {
    void window.deferredPrompt.prompt();
    void window.deferredPrompt.userChoice.then(() => {
      window.deferredPrompt = null;
    });
  }
}
shareImageButton.addEventListener("click", openCreatePostModal);

function hideCreatePostArea() {
  createPostArea.style.display = "none";
  closeHideTimer = undefined;
}

export function closeCreatePostModal() {
  imagePickerArea.style.display = "none";
  videoPlayer.style.display = "none";
  canvasElement.style.display = "none";
  captureButton.style.display = "inline";
  locationButton.style.display = "inline";
  locationLoader.style.display = "none";
  if (videoPlayer.srcObject) {
    (videoPlayer.srcObject as MediaStream).getVideoTracks().forEach((track) => track.stop());
  }
  createPostArea.style.transform = "translateY(100vh)";
  const onEnd = (event: TransitionEvent) => {
    if (event.target !== createPostArea || event.propertyName !== "transform") return;
    createPostArea.removeEventListener("transitionend", onEnd);
    hideCreatePostArea();
  };
  createPostArea.addEventListener("transitionend", onEnd);
  // Fallback for environments (and reduced-motion) that never fire transitionend.
  if (closeHideTimer !== undefined) window.clearTimeout(closeHideTimer);
  closeHideTimer = window.setTimeout(() => {
    createPostArea.removeEventListener("transitionend", onEnd);
    hideCreatePostArea();
  }, 350);
}
closeCreatePostModalButton.addEventListener("click", closeCreatePostModal);

function clearCards() {
  while (sharedMomentsArea.hasChildNodes()) {
    sharedMomentsArea.removeChild(sharedMomentsArea.lastChild!);
  }
}

interface PostCard {
  image: string;
  title: string;
  location: string;
}

const UNSAFE_IMAGE_CHARS = /[\s"'\\]/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function apiOrigin(): string | null {
  try {
    return new URL(API_SERVER).origin;
  } catch {
    return null;
  }
}

/**
 * URL safe to paint as a card background. Allows an https URL, a same-origin
 * path, or an http URL on the configured API (local uploads are served from
 * there). Anything else is dropped so a post cannot inject another scheme.
 */
export function safeCardImageUrl(image: unknown, pageOrigin?: string): string | null {
  if (typeof image !== "string") return null;
  const value = image.trim();
  if (!value || hasControlChar(value) || UNSAFE_IMAGE_CHARS.test(value)) return null;

  const origin = pageOrigin ?? globalThis.location?.origin ?? "";
  const isPath = value.startsWith("/") && !value.startsWith("//");

  if (isPath) {
    if (!origin) return value;
    try {
      const url = new URL(value, origin);
      if (url.origin !== origin || url.href.includes("\\") || url.href.includes('"')) return null;
      return url.href;
    } catch {
      return null;
    }
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.href.includes("\\") || url.href.includes('"')) return null;
  if (url.protocol === "https:") return url.href;
  if (url.protocol === "http:" && url.origin === apiOrigin()) return url.href;
  return null;
}

function createCard(card: PostCard): void {
  const cardWrapper = document.createElement("div");
  cardWrapper.className = "shared-moment-card bg-white rounded-lg shadow-md overflow-hidden";

  const cardTitle = document.createElement("div");
  cardTitle.className = "card-image-area bg-cover bg-center bg-no-repeat bg-black flex items-end";
  const imageUrl = safeCardImageUrl(card.image);
  if (imageUrl) cardTitle.style.backgroundImage = `url("${imageUrl}")`;

  const cardTitleText = document.createElement("h2");
  cardTitleText.className = "p-3 text-white text-base font-medium drop-shadow";
  cardTitleText.textContent = card.title;
  cardTitle.appendChild(cardTitleText);

  const cardText = document.createElement("div");
  cardText.className = "p-3 text-gray-600 text-center text-sm";
  cardText.textContent = card.location;

  cardWrapper.appendChild(cardTitle);
  cardWrapper.appendChild(cardText);
  sharedMomentsArea!.appendChild(cardWrapper);
}

function createCards(cards: PostCard[]) {
  cards.forEach((card) => createCard(card));
}

// Sample moments bundled with the app. Used only when the local API cannot be
// reached *and* there is nothing in IDB.
export const FALLBACK_POSTS: PostCard[] = [
  {
    image: "/src/images/sf-boat.jpg",
    title: "Sailboats at the pier",
    location: "San Francisco, CA",
  },
  {
    image: "/src/images/main-image.jpg",
    title: "A walk downtown",
    location: "San Francisco, CA",
  },
];

function setFeedStatus(message: string | null, kind: "empty" | "error" | null = null): void {
  const el = document.getElementById("feed-status");
  if (!el) return;
  if (!message) {
    el.hidden = true;
    el.textContent = "";
    el.removeAttribute("data-kind");
    return;
  }
  el.hidden = false;
  el.textContent = message;
  if (kind) el.dataset.kind = kind;
  else el.removeAttribute("data-kind");
}

async function readCachedPosts(): Promise<PostCard[]> {
  if (!("indexedDB" in window)) return [];
  try {
    return (await getItems("posts")) as PostCard[];
  } catch {
    return [];
  }
}

function postsFromPayload(data: unknown): PostCard[] {
  if (Array.isArray(data)) return data as PostCard[];
  if (data && typeof data === "object") return Object.values(data as Record<string, PostCard>);
  return [];
}

function hasCacheId(post: unknown): post is PostCard & { id: string | number } {
  if (!post || typeof post !== "object") return false;
  const id = (post as { id?: unknown }).id;
  if (typeof id === "string") return id.length > 0;
  if (typeof id === "number") return Number.isFinite(id);
  return false;
}

// Called only after the response parsed. Records without an id are skipped so
// one of them cannot abort the write, and the clear shares the puts' transaction.
async function persistPosts(posts: PostCard[]): Promise<void> {
  if (!("indexedDB" in window)) return;
  try {
    await replaceItems("posts", posts.filter(hasCacheId));
  } catch {
    // The live feed is already decided. A cache write must not look like an outage.
  }
}

// Prefer the live feed, then IDB, then a small local sample so a down API or
// an offline demo still shows something rather than a blank page.
export async function loadDataAndUpdate(): Promise<void> {
  const cachedPromise = readCachedPosts();

  let network: { ok: true; posts: PostCard[] } | { ok: false };
  try {
    const res = await fetch(POSTS_URL);
    if (!res.ok) {
      network = { ok: false };
    } else {
      network = { ok: true, posts: postsFromPayload(await res.json()) };
    }
  } catch {
    network = { ok: false };
  }

  const cached = await cachedPromise;

  if (network.ok) {
    clearCards();
    if (network.posts.length) {
      setFeedStatus(null);
      createCards(network.posts);
    } else {
      setFeedStatus("No moments yet — tap + to share one.", "empty");
    }
    await persistPosts(network.posts);
    return;
  }

  if (cached.length) {
    clearCards();
    setFeedStatus(null);
    createCards(cached);
    return;
  }

  clearCards();
  setFeedStatus("Live feed is unavailable right now. Showing sample moments.", "error");
  createCards(FALLBACK_POSTS);
}

void loadDataAndUpdate();

const SHARE_FAILED = "Could not share that moment.";

async function shareErrorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === "string" && body.error.trim()) return body.error;
  } catch {
    // The response was not JSON. The generic message still tells the user it failed.
  }
  return SHARE_FAILED;
}

async function submitPost(): Promise<boolean> {
  const id = new Date().toISOString();
  const postData = new FormData();
  postData.append("id", id);
  postData.append("title", titleInput.value);
  postData.append("location", locationInput.value);
  postData.append("file", picture!, id + ".png");
  postData.append("rawLocationLat", String(fetchedLocation.lat));
  postData.append("rawLocationLng", String(fetchedLocation.lng));

  try {
    const res = await fetch(STORE_POST_DATA_URL, { method: "POST", body: postData });
    if (!res.ok) {
      showToast(await shareErrorMessage(res));
      return false;
    }
  } catch {
    // No active worker or no SyncManager, so a sync-posts row would never be sent.
    // Keep the draft and do not claim it will sync later.
    showToast(SHARE_FAILED);
    return false;
  }
  loadDataAndUpdate();
  return true;
}

async function submitPostViaSyncManager(): Promise<boolean> {
  const sw = await navigator.serviceWorker.ready;
  const post = {
    id: new Date().toISOString(),
    title: titleInput.value,
    location: locationInput.value,
    picture,
    rawLocation: fetchedLocation,
  };
  try {
    await writeItem("sync-posts", post);
  } catch {
    showToast(SHARE_FAILED);
    return false;
  }
  try {
    await (sw as any).sync.register("sync-new-posts");
  } catch {
    // The post is already in sync-posts. The next visit registers this tag again.
  }
  showToast("Your Post was saved for syncing!");
  return true;
}

export function clearPostForm() {
  titleInput.value = "";
  locationInput.value = "";
  pictureToken += 1;
  picture = undefined;
  pictureReady = Promise.resolve();
  imagePicker.value = "";
  markImageReady(false);
}

form.addEventListener("submit", async (evt) => {
  evt.preventDefault();
  await waitForChosenPicture();
  if (titleInput.value.trim() === "" || locationInput.value.trim() === "") {
    alert("Please enter valid data!");
    return;
  }
  if (!picture) {
    alert("Please capture or pick an image!");
    return;
  }

  const swReg =
    "serviceWorker" in navigator && navigator.serviceWorker
      ? await navigator.serviceWorker.getRegistration()
      : undefined;

  const saved =
    swReg?.active && "SyncManager" in window
      ? await submitPostViaSyncManager()
      : await submitPost();
  if (!saved) return;

  clearPostForm();
  closeCreatePostModal();
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    const msg = event as MessageEvent;
    if (msg.ports?.[0]) msg.ports[0].postMessage("ACK");
    if (msg.data === "refresh") {
      loadDataAndUpdate();
    }
  });
}
