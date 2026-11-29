import { Storage } from "@google-cloud/storage";
import admin from "firebase-admin";
import * as functions from "firebase-functions";
import webpush from "web-push";
import { handleSaveSubscription, handleStorePostData } from "./handlers.js";

// Firebase coordinates — overridable via env (e.g. functions/.env, see
// .env.example) so a fork can target its own project. Defaults preserve the
// original `pwagram-439bb` backend. None of these are secrets.
const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "pwagram-439bb";
const DATABASE_URL = process.env.FIREBASE_DATABASE_URL || `https://${PROJECT_ID}.firebaseio.com/`;
const STORAGE_BUCKET = process.env.FIREBASE_STORAGE_BUCKET || `${PROJECT_ID}.appspot.com`;
// VAPID public key is the (non-secret) pair of VAPID_PRIVATE_KEY.
const VAPID_PUBLIC_KEY =
  process.env.VAPID_PUBLIC_KEY ||
  "BH1lo34DNnIy__lc7nzIMyDr2tBmGqqoRThEoRzoj2GehQ8Yg4_X2JvkHfX06Vbqxjys6I0fz2mGLu2nkC45S5o";

// Cloud Functions provides Application Default Credentials. A key file is not
// read here; local emulator runs set GOOGLE_APPLICATION_CREDENTIALS instead.
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    databaseURL: DATABASE_URL,
    storageBucket: STORAGE_BUCKET,
  });
}

const storage = new Storage({ projectId: PROJECT_ID });

// Configure Web Push once, before any request can write a post. A missing or
// invalid key disables fan-out instead of failing the request after the save.
let pushEnabled = false;
if (process.env.VAPID_PRIVATE_KEY) {
  try {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || "mailto:bushidocodes@gmail.com",
      VAPID_PUBLIC_KEY,
      process.env.VAPID_PRIVATE_KEY,
    );
    pushEnabled = true;
  } catch (err) {
    console.error("Web Push is disabled because VAPID details are invalid", err);
  }
}

async function uploadFile(localPath, contentType, token) {
  const bucket = storage.bucket(STORAGE_BUCKET);
  const [uploadedFile] = await bucket.upload(localPath, {
    metadata: {
      contentType,
      metadata: {
        firebaseStorageDownloadTokens: token,
      },
    },
  });
  return (
    `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/` +
    `${encodeURIComponent(uploadedFile.name)}?alt=media&token=${token}`
  );
}

async function listSubscriptions() {
  const snap = await admin.database().ref("subscriptions").once("value");
  const rows = [];
  snap.forEach((child) => {
    try {
      rows.push(child.val());
    } catch (err) {
      console.error("Skipping unreadable subscription", err);
    }
  });
  return rows;
}

export const storePostData = functions.https.onRequest((request, response) =>
  handleStorePostData(request, response, {
    uploadFile,
    savePost: (post) => admin.database().ref("posts").push(post),
    listSubscriptions,
    sendNotification: (subscription, payload) => webpush.sendNotification(subscription, payload),
    pushEnabled,
  }),
);

export const saveSubscription = functions.https.onRequest((request, response) =>
  handleSaveSubscription(request, response, {
    saveSubscription: (record) => admin.database().ref("subscriptions").push(record),
  }),
);
