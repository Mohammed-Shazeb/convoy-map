# ConvoyMap Project Context

> **Purpose:** This is the fast-start context for humans and LLMs working on ConvoyMap. Read this file before scanning the repository. It describes the current implementation, not an idealized future architecture.
>
> **Last reviewed:** 2026-10-27
>
> **Source of truth:** Runtime behavior is defined by the source files listed below. If this document conflicts with code, update this document after confirming the code behavior.

## 1. Product summary

ConvoyMap is a real-time trip coordination web application. A user signs in with Google, creates or joins a trip using a short trip code, sees a lobby for group trips, and tracks convoy members on a live Leaflet map. The browser uses REST for durable operations and initial state, and Socket.IO for live participant/location/status updates.

Primary user flows:

1. **Authenticate:** Google Identity Services returns an ID token. The frontend sends it to `POST /api/auth/google`.
2. **Create a trip:** A user supplies username, source, destination, trip mode, and vehicle details.
   - Solo trips start immediately.
   - Group trips create a lobby and a six-character trip code.
3. **Join a group trip:** A signed-in user enters the trip code and vehicle details.
4. **Lobby:** Participants are loaded over REST and kept current with `participants-updated`. The host starts the trip.
5. **Live trip:** The client loads the route, participants, and saved locations, then joins a Socket.IO room. Browser geolocation sends location updates over REST; live events update other members.
6. **End trip:** Only the host can complete an active trip.

## 2. Repository map

```text
convoy-map/
├── backend/
│   ├── server.js                 # Express + HTTP + Socket.IO entry point
│   ├── package.json              # Backend scripts/dependencies
│   ├── config/db.js              # Mongoose connection
│   ├── models/                   # Mongoose User, Trip, Vehicle schemas
│   ├── controllers/              # HTTP handlers and domain behavior
│   ├── routes/                   # Express route-to-controller wiring
│   ├── middleware/               # Auth, rate limits, error handling
│   ├── services/map.service.js   # Nominatim/OSRM integration and memory cache
│   ├── utils/                    # Validation, Redis, logging, room codes
│   └── tests/                    # Vitest unit/security-oriented tests
├── frontend/
│   ├── src/main.jsx              # React bootstrap + Google provider
│   ├── src/App.jsx               # Browser routes
│   ├── src/pages/                # Home/create/join/lobby/live screens
│   ├── src/services/api.js       # REST client and browser auth storage
│   ├── src/services/socket.js    # Socket.IO client factory
│   ├── src/utils/auth.js         # Authentication presence helper
│   ├── src/utils/tripSession.js  # Per-trip localStorage session + identity lookup
│   ├── src/assets/               # Branding and template assets
│   └── *.config.js               # Vite and ESLint configuration
├── convoy-stress.yml             # Artillery Socket.IO benchmark scenario
├── README.md                     # Setup and endpoint overview
└── CONTEXT.md                    # This document
```

Generated or environment-specific content:

- `backend/node_modules/`, `frontend/node_modules/`: installed dependencies; do not edit.
- `frontend/dist/`: Vite build output; do not edit as source.
- `backend/logs/`: runtime JSONL log files; do not use as application source.
- `.env` files: local secrets/configuration; never commit them.
- `package-lock.json`: generated dependency lockfiles; change only through npm dependency operations.

## 3. Technology and runtime

### Backend

- Node.js, ECMAScript modules (`"type": "module"`).
- Express 5 HTTP API.
- Mongoose 9 / MongoDB for durable data.
- Socket.IO 4 for real-time rooms/events.
- Google `google-auth-library` for ID-token verification.
- Redis via `ioredis`, optional. It is used for sessions, token blacklist, and short-lived trip caches.
- `express-rate-limit` for global, trip-creation, and location-update limits.
- Native `fetch` for external map providers.
- Vitest 3 for tests.

### Frontend

- React 19 with Vite 8.
- React Router 7.
- `@react-oauth/google` for sign-in.
- Leaflet and React Leaflet for maps.
- Socket.IO client for real-time updates.
- Lucide React for icons.
- JavaScript/JSX, not TypeScript.

### External services

- Google OAuth/Identity Services: credentials and ID token validation.
- MongoDB: required for normal application behavior.
- Redis: optional; without it, the app continues with no server session/cache.
- Nominatim OpenStreetMap: geocoding, reverse geocoding, suggestions.
- OSRM public router: driving route geometry and turn steps.

## 4. Local configuration

Create `backend/.env` from `backend/.env.example`:

```dotenv
PORT=9080
MONGO_URI=mongodb://127.0.0.1:27017/convoymap
GOOGLE_CLIENT_ID=your_google_web_client_id.apps.googleusercontent.com
REDIS_URL=redis://default:<password>@<host>:<port>
```

Create `frontend/.env` from `frontend/.env.example`:

```dotenv
VITE_API_BASE_URL=http://localhost:9080/api
VITE_GOOGLE_CLIENT_ID=your_google_web_client_id.apps.googleusercontent.com
```

The frontend Socket.IO URL defaults independently to `http://localhost:9080` in `src/services/socket.js`; `VITE_SOCKET_URL` is supported by code even though it is not present in the current frontend example file.

Optional backend variables:

- `FRONTEND_URL`: additional allowed CORS origin. The server also allows localhost ports 3000, 5173, and 9080.
- `NODE_ENV=production`: makes the session cookie `secure`.
- `LOG_DIR`: backend log directory; defaults to `./logs`.
- `REDIS_CONNECTION_STRING`: alternative name accepted by Redis setup.

Never put real credentials in this context file, README, source, or benchmark configuration.

## 5. Install, run, test, build

From `convoy-map/`:

```powershell
cd backend
npm install
npm run dev       # nodemon server.js
```

In another terminal:

```powershell
cd frontend
npm install
npm run dev       # Vite, normally http://localhost:5173
```

Backend:

```powershell
cd backend
npm start         # node server.js
npm test          # vitest run
```

Frontend:

```powershell
cd frontend
npm run lint
npm run build
npm run preview
```

Backend defaults to `http://localhost:9080`. Health check: `GET /healthz` returns `{ "status": "ok" }`. If the configured port is busy, the backend retries up to three subsequent ports.

## 6. Backend request pipeline

`backend/server.js`:

1. Loads dotenv.
2. Creates Express and an HTTP server.
3. Creates Socket.IO attached to the HTTP server.
4. Configures CORS with an allow-list and credentials.
5. Adds JSON parsing, request logging, and the general API rate limiter.
6. Starts MongoDB connection without blocking process startup.
7. Mounts routes:
   - `/api/auth` → auth routes
   - `/api` → map routes
   - `/api/users` → user routes
   - `/api/trips` → trip routes
   - `/api/sessions` → session routes
8. Adds `/healthz` and the error handler.
9. Starts the HTTP server and configures Socket.IO event handlers.

`backend/config/db.js` logs connection failure and returns `false` rather than exiting. The application can therefore start in a degraded state, but Mongo-backed operations will fail.

## 7. Data model

### User (`backend/models/user.model.js`)

Fields:

- `username` (required string)
- `tripId` (ObjectId → Trip, nullable)
- `vehicleId` (ObjectId → Vehicle, nullable)
- `isHost` (boolean)
- `authProvider` (usually `google`)
- `authSub` (Google subject, indexed)
- `location.lat`, `location.lng` (nullable numbers)
- `speed` (number, default 0)
- `heading` (number, default 0)
- `lastLocationUpdate` (nullable Date)
- timestamps

Indexes include `tripId`, `tripId + username`, `lastLocationUpdate`, `authProvider + authSub`, and sparse `tripId + authSub`.

### Trip (`backend/models/trip.model.js`)

Fields:

- `tripCode` (required, unique string)
- `source`, `destination` (required strings)
- `status`: `active | completed | cancelled`, default `active`
- `hostId` (required ObjectId → User)
- `tripMode`: `solo | group`, default `solo`
- `hasStarted` (boolean)
- `startedAt`, `completedAt` (nullable Dates)
- timestamps

Indexes support active-trip lookup, code lookup, and host lookup.

### Vehicle (`backend/models/vehicle.model.js`)

Fields:

- `tripId` (required ObjectId → Trip)
- `vehicleName` (required string)
- `type` (required string)
- timestamps

Vehicle types accepted by live location updates are `car`, `bike`, and `others`, although the Mongoose schema itself does not enforce that enum.

### Relationships

```text
Trip.hostId ───────────────> User
User.tripId ───────────────> Trip
User.vehicleId ────────────> Vehicle
Vehicle.tripId ────────────> Trip
```

There is no separate location collection. The latest location is stored on each User document. A pending in-memory queue is used to batch writes.

## 8. Authentication and authorization

### Login

`POST /api/auth/google` accepts `{ credential }`.

1. Verifies the Google ID token against `GOOGLE_CLIENT_ID`.
2. Checks `payload.sub` and expiry.
3. Creates a profile response.
4. If Redis is available, creates `session:<random UUID>` with a 30-day TTL and sets an HttpOnly `session_token` cookie.
5. Returns `profile`, `sessionToken` (for compatibility/testing), `googleToken`, and `expiresAt`.

### Auth middleware

`backend/middleware/auth.middleware.js` (`requireGoogleAuth`) reads:

1. `Authorization: Bearer <token>`, or
2. the manually parsed `session_token` cookie.

It checks the Redis blacklist, accepts a Redis session mapping when present, otherwise verifies the token with Google, checks expiry, and stores the normalized identity on `req.authUser`:

```js
{
  googleId,
  email,
  name,
  picture,
  tokenExpiry,
  isSession?
}
```

All trip/user/session routes except map routes require this middleware. Map lookup endpoints are currently public.

### Frontend auth storage

`frontend/src/services/api.js` stores:

- `convoy_google_credential`
- `convoy_google_expires_at`
- `convoy_auth_profile`

When Redis created a session, the client stores only the profile and relies on the cookie. Otherwise it stores the Google token and expiry for bearer headers. Requests always use `credentials: 'include'`.

## 9. REST API contract

Base URL: `/api`. All trip/user/session endpoints require Google/session auth unless noted.

### Auth

| Method | Path | Purpose |
|---|---|---|
| POST | `/auth/google` | Verify Google credential and create optional Redis session |

### Trips

| Method | Path | Purpose |
|---|---|---|
| POST | `/trips/create` | Create host user, trip, and vehicle; solo starts immediately |
| POST | `/trips/join` | Join an active group trip by code; duplicate Google identity is idempotent |
| GET | `/trips/code/:tripCode` | Look up active group trip and participant count |
| GET | `/trips/:tripId/status` | Read trip metadata/status |
| POST | `/trips/:tripId/start` | Host starts a group trip |
| POST | `/trips/:tripId/end` | Authenticated host completes an active trip |
| POST | `/trips/:tripId/location` | Validate/queue latest location for a participant |
| GET | `/trips/:tripId/locations` | Read cached/current participant locations |
| GET | `/trips/:tripId/participants` | Read cached/current participant list |

Creation is limited to 10 requests/15 minutes/IP. Location updates are limited to 100 requests/minute/IP. All API requests are limited to 1000/15 minutes/IP.

### Users

| Method | Path | Purpose |
|---|---|---|
| GET | `/users/:userId` | Read own user summary; rejects another user ID |
| POST | `/users/logout` | Blacklist bearer token and remove matching Redis session |
| POST | `/users/leave-trip` | Clear the authenticated user's trip membership |
| POST | `/users/delete` | Delete the authenticated user |

### Sessions

| Method | Path | Purpose |
|---|---|---|
| GET | `/sessions` | List Redis sessions belonging to current Google subject |
| POST | `/sessions/revoke` | Revoke one session or `{ sessionId: "all" }` |

### Map

These are mounted directly under `/api` and are currently unauthenticated:

| Method | Path | Purpose |
|---|---|---|
| GET | `/geocode?q=...` | First Nominatim result |
| GET | `/reverse-geocode?lat=...&lon=...` | Reverse lookup |
| GET | `/route?from=...&to=...` | Geocode both names and fetch OSRM route |
| GET | `/route?fromLat=...&fromLng=...&toLat=...&toLng=...` | Fetch route from coordinates |
| GET | `/suggest?q=...` | Up to eight ranked location suggestions |

## 10. Trip lifecycle and controller behavior

### Create

`createTrip` sanitizes username, source, destination, vehicle name, trip mode, and vehicle type. It creates a host User, then retries up to five times on duplicate trip-code collisions. Trip and Vehicle creation/update occur in a Mongo transaction. The host is linked to the trip and vehicle after creation.

- Group: `hasStarted=false`, returns `tripCode`.
- Solo: `hasStarted=true`, `startedAt=now`, no lobby.

### Join

`joinTrip` uppercases the code, requires an active non-solo trip, and creates a User + Vehicle transactionally. A matching authenticated `authSub` already in the trip returns the existing membership instead of creating another one.

### Start/end

- `startTrip` checks the supplied `userId` against `trip.hostId`, sets `hasStarted` and `startedAt`, clears caches, then emits `trip-started`.
- `endTrip` resolves the authenticated user from Google subject + trip, checks host ownership, sets `status=completed` and `completedAt`, clears caches, then emits `trip-ended`.

## 11. Location and caching behavior

`backend/controllers/location.controller.js`:

- Validates latitude `[-90, 90]` and longitude `[-180, 180]`.
- Validates speed `[0, 500]`, rounds to two decimals, and defaults invalid values to `0`.
- Normalizes heading into `[0, 360)`.
- Stores only the newest pending payload per user in a process-local `Map`.
- Flushes pending updates every 4000 ms with unordered `User.bulkWrite`.
- Broadcasts `receive-location` after the flush.
- Considers a participant online when `lastLocationUpdate` is no more than 25 seconds old.
- Uses Redis cache TTL of 5 seconds for locations and participants.
- Redis failures are logged and bypassed; Mongo remains the source of durable state.

Important operational consequence: the pending queue and timer are process-local. Multiple backend instances do not share pending updates, and a process crash can lose updates not yet flushed.

The trip controller also clears the same cache keys after membership/lifecycle changes.

## 12. Socket.IO contract

The Socket.IO server is attached to the backend HTTP server and uses the same CORS allow-list. The intended authentication middleware verifies a Google token from socket auth/header and sets `socket.data.googleId`.

Client factory: `frontend/src/services/socket.js`.

### Client-to-server events

| Event | Payload | Behavior |
|---|---|---|
| `join-trip-room` | `tripId` | Authorize membership and join trip room for live updates |
| `subscribe-lobby` | `tripId` | Authorize membership and join lobby room |
| `send-location` | `{ tripId, latitude, longitude, speed, heading }` | Broadcast a live location to room peers |

### Server-to-client events

| Event | Payload/meaning |
|---|---|
| `receive-location` | User ID, latitude/longitude, speed, heading, timestamp |
| `participants-updated` | Trip ID, count, participant/vehicle summaries |
| `trip-started` | Trip ID and start timestamp |
| `trip-ended` | Trip ID, completed status, completion timestamp |
| `error` | Authorization or socket error message |

The frontend lobby (`TripLobbyPage`) subscribes to `subscribe-lobby`, refreshes participants on every reconnect, and listens for `participants-updated` and `trip-started`. The live page creates a socket, joins the trip room, refreshes its snapshot on reconnect, listens for `receive-location` and `trip-ended`, and cleans up listeners on unmount. Both pages track `connecting`/`connected`/`reconnecting` and show a reconnect banner when the transport drops.

## 13. Frontend routes and responsibilities

Defined in `frontend/src/App.jsx`:

| Route | Component | Responsibility |
|---|---|---|
| `/` | `HomePage` | Google sign-in, username, create/join navigation |
| `/create` | `CreateTripPage` | Source/destination suggestions, route preview, trip creation |
| `/join` | `JoinTripPage` | Trip-code lookup, participant count, vehicle details, join |
| `/trip/:tripId/lobby` | `TripLobbyPage` | Waiting room: trip code, members, host start action |
| `/trip/:tripId` | `TripLivePage` | Live map, route, geolocation, share/end trip, socket state |
| `*` | Navigate | Redirect to `/` |

Create/join no longer render their own lobby UI. Group creation navigates to `/trip/:tripId/lobby`; solo creation and already-started joins go straight to `/trip/:tripId`. The lobby redirects to the live page when the trip starts, and the live page redirects back to the lobby if a group trip has not started.

Common frontend state passed through React Router `location.state` includes:

```js
{
  tripId,
  userId,
  tripCode,
  source,
  destination,
  tripMode,
  hasStarted,
  isHost,
  sourceCoordinates,
  destinationCoordinates
}
```

Route state is treated as an optimization, not a source of truth. Each trip's identity and route details are also persisted in `localStorage` (`convoy_trip_session:<tripId>`) via `frontend/src/utils/tripSession.js`, so a refresh restores the trip and then refreshes `GET /trips/:id/status`, `/participants`, and `/locations`. The pages show a loading state during that restore and an error state with Retry / Back home if it fails. They never silently redirect home because state was lost.

## 14. Validation rules

`backend/utils/validation.js` is the active sanitization utility:

- Username: trimmed, 1–50 chars, ASCII letters/numbers/space/underscore/hyphen.
- Vehicle name: trimmed, 1–100 chars, same character set.
- Location text: trimmed, 1–255 chars; letters, numbers, whitespace, commas, periods, hyphens, parentheses, ampersand.
- Coordinates: finite numeric values and geographic bounds.
- Speed: invalid/out-of-range becomes `0`, max 500.
- Heading: invalid becomes `0`; normalized modulo 360.

`backend/utils/schemas.js` contains a generic schema validator and schemas for trip creation/join/location, but the current route wiring primarily calls the explicit sanitizers in controllers. Check usage before extending the generic validator.

## 15. Map service behavior

`backend/services/map.service.js`:

- Nominatim search endpoint with a six-second timeout and a User-Agent header.
- OSRM driving routes with full GeoJSON geometry and steps.
- In-memory cache with max 500 entries.
- Cache TTLs: geocode/suggest 2 minutes, reverse geocode 5 minutes.
- Coalesces concurrent requests for the same normalized key through `pendingRequests`.
- Cache is process-local and is not Redis-backed.

Map failures surface as HTTP 500 responses from controllers; missing results are 404 for geocode/reverse lookup and “no route found” errors for routing.

## 16. Tests and quality status

Current backend tests:

- `tests/validation.test.js`: detailed validation and sanitization tests plus placeholder suites for concurrency, auth, cache, and recovery.
- `tests/auth.middleware.test.js`: missing token, blacklist, and valid Google token paths.
- `tests/user.controller.test.js`: logout, leave-trip membership, and self-delete authorization paths.

Several tests are intentionally placeholders with comments and do not exercise real HTTP/database/socket integration. There is no frontend test suite currently listed.

Before changing backend behavior, run:

```powershell
cd backend
npm test
```

Before changing frontend behavior, run:

```powershell
cd frontend
npm run lint
npm run build
```

## 17. Known implementation caveats

These are important facts for an LLM to know before proposing changes:

1. `backend/server.js` contains an older fully commented implementation followed by the active implementation. Edit the active, uncommented section unless intentionally removing historical code.
2. The active Socket.IO server contains benchmark/testing bypass logic for the literal token `benchmark_test_token`, including a forced mock user ID and room/location authorization bypass. Treat this as non-production code and remove or gate it before production deployment.
3. `convoy-stress.yml` deliberately uses that benchmark token and fake trip ID `trip-999`; it is not a normal authenticated integration test.
4. Redis is optional. Session-cookie authentication, session listing/revocation, blacklist enforcement, and shared trip caches are reduced or unavailable when Redis is not configured.
5. Session creation attempts `res.cookie`/`res.clearCookie`, but the server does not use `cookie-parser`; request auth manually parses the raw Cookie header.
6. `startTrip` trusts a client-supplied `userId` for the host comparison instead of deriving it solely from `req.authUser`; preserve this distinction when auditing authorization.
7. Location flushing is in-memory and delayed by four seconds; REST accepts updates with HTTP 202 before the Mongo write occurs.
8. Map endpoints are public and use public third-party services with provider limits; do not add high-frequency polling without considering rate limits and caching.
9. The frontend keeps per-trip identity/route data in `localStorage` (`convoy_trip_session:<tripId>`) because route state does not survive refreshes. This is a UX cache only; authorization still comes from the session cookie/bearer token on every request.
10. The frontend README is still the default Vite template; the root README is the authoritative setup overview.
11. Some source files contain existing logging/error-handling inconsistencies. Avoid broad refactors while changing a feature; preserve explicit HTTP errors and existing response shapes.

## 18. Change guidance for future work

1. Start with this file and the specific source files named in the relevant section.
2. Trace both REST and Socket.IO paths for any real-time feature.
3. Preserve the `req.authUser.googleId` ownership model and verify trip membership before reading/writing trip data.
4. Keep response fields compatible with `frontend/src/services/api.js` and page router state.
5. Update cache invalidation whenever trip membership, lifecycle, or location persistence behavior changes.
6. Do not edit generated `dist` or dependency files manually.
7. Never commit `.env` files, Google credentials, MongoDB URIs, Redis URLs, session tokens, or runtime logs.
8. After implementation, run the smallest relevant test/lint/build command and update this context file if architecture, contracts, or commands changed.

## 19. Quick file index

### Backend entry and infrastructure

- `backend/server.js`: application composition, CORS, auth/socket setup, route mounting, server startup.
- `backend/config/db.js`: Mongo connection.
- `backend/middleware/auth.middleware.js`: bearer/cookie Google or Redis-session authentication.
- `backend/middleware/rateLimit.middleware.js`: rate limits.
- `backend/middleware/error.middleware.js`: final Express error handler.
- `backend/utils/logger.js`: JSONL file/console logging and HTTP request logging.
- `backend/utils/redisClient.js`: lazy optional Redis client.
- `backend/utils/generateRoomCode.js`: trip code generation.

### Backend domain

- `backend/controllers/auth.controller.js`: Google login and session creation.
- `backend/controllers/trip.controller.js`: create/join/status/start/end and participant broadcast.
- `backend/controllers/location.controller.js`: location validation, queue/flush, live location/participant reads.
- `backend/controllers/map.controller.js`: map service HTTP adapters.
- `backend/controllers/user.controller.js`: profile, logout, leave, delete.
- `backend/controllers/sessions.controller.js`: Redis session listing/revocation.
- `backend/models/*.model.js`: Mongo schemas.
- `backend/routes/*.routes.js`: route declarations.
- `backend/services/map.service.js`: external provider calls and memory cache.
- `backend/utils/validation.js`: active input sanitizers/normalizers.
- `backend/utils/schemas.js`: generic validation framework and currently lightly used schemas.

### Frontend

- `frontend/src/main.jsx`: root render and Google provider.
- `frontend/src/App.jsx`: route table.
- `frontend/src/pages/HomePage.jsx`: authentication and entry actions.
- `frontend/src/pages/CreateTripPage.jsx`: trip creation form/map flow.
- `frontend/src/pages/JoinTripPage.jsx`: trip-code join flow.
- `frontend/src/pages/TripLobbyPage.jsx`: routed lobby (`/trip/:tripId/lobby`), member list, host start flow.
- `frontend/src/pages/TripLivePage.jsx`: live map, route, geolocation, sockets, reconnect/ended states.
- `frontend/src/services/api.js`: API base URL, auth storage, all REST client functions.
- `frontend/src/services/socket.js`: authenticated Socket.IO client.
- `frontend/src/utils/tripSession.js`: per-trip `localStorage` session save/restore and participant identity resolution.
- `frontend/src/utils/auth.js`: local authentication presence check.
- `frontend/src/pages/*.css`, `frontend/src/App.css`, `frontend/src/index.css`: presentation styles.

