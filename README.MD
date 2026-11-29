# PWAGram

A simple Instagram clone built for Maximilian Schwarzmüller's "Progressive Web Apps - Complete Guide" course on udemy.com.

# How to Use

You need [Node.js](https://nodejs.org) and [pnpm](https://pnpm.io) installed on your machine. Simply download the Node.js installer from [nodejs.org](https://nodejs.org) and install pnpm via `npm install -g pnpm`.

Once Node.js and pnpm are installed, open your command prompt or terminal and **navigate into this project folder**. There, run `pnpm install` to install all required dependencies.

Finally, run `pnpm start:dev` to start the UI and the API together. Visit [localhost:1338](http://localhost:1338) to see the app. The API listens on [localhost:1340](http://localhost:1340).

`pnpm dev` starts only the UI. `pnpm serve:api` starts only the API. If the API is not running, the feed falls back to two sample cards.

`pnpm test` runs the unit tests. `pnpm lint` checks formatting and lint rules, and `pnpm typecheck` type-checks the client and the API. `pnpm test:e2e` runs the browser tests against the production build, so run `pnpm build` before it.

# Configuration

No setup is required. Copy `.env.example` to `.env` only when you want to change a default. `VITE_*` values are baked into the client and are public. `VAPID_PRIVATE_KEY` is the only secret.

- `VITE_API_SERVER` — base URL for posts and push subscriptions. Default `http://localhost:1340`.
- `PORT` — API port. Default `1340` (not 1337 or 1338).
- `DATABASE_PATH` — SQLite file. Leave unset for an in-memory database that reseeds on every start.
- `UPLOADS_PATH` — where uploaded images are stored. Default `server/uploads`. They are served by the API.
- `CORS_ORIGIN` — comma-separated browser origins. Leave unset locally to allow any origin.
- Sharing is limited to 30 posts a minute from one IP. Past that, the API answers 429 and does not save the image.
- `VITE_VAPID_PUBLIC_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` — Web Push. If the private key is missing, a new post is still saved and push is skipped.

Generate a VAPID key pair with `npx web-push generate-vapid-keys`.
