<div align="center">

# ConvoyMap

### A shared map for everyone on the trip

Create a trip, invite your group, and follow your convoy with live location updates.

[Watch the demo](https://www.linkedin.com/feed/update/urn:li:activity:7471452632818118656/) · [Get started](#getting-started) · [Architecture](#architecture) · [Documentation](#documentation)

</div>

![ConvoyMap home screen with trip creation, Google sign-in, and a shared map](docs/images/convoymap-home.png)

<sub>The home screen uses demonstration vehicle positions. Active trips display participant GPS updates. Basemap: Esri World Light Gray Canvas.</sub>

## Overview

ConvoyMap is a web application for coordinating journeys across multiple vehicles. A host creates a group trip and shares a six-character code. Participants join a lobby, then follow the route and each other on a shared map once the host starts the trip.

The application combines Google sign-in, trip membership checks, and live updates with clear feedback when a location becomes stale or GPS is unavailable. Solo trips are also supported and start without a group lobby.

**Project status:** Local automated checks and simulated browser tests pass. Physical-device acceptance tests and deployed load testing remain necessary before a public launch. See [tracking validation](TRACKING_VALIDATION.md) for the recorded results and remaining checks.

## What you can do

| Capability | Experience |
| --- | --- |
| Create or join a trip | Start a solo journey or invite others using a group trip code. |
| Coordinate in a lobby | See participants arrive before the host starts the trip. |
| Follow the convoy | View vehicle positions on a shared Leaflet map with smooth marker movement. |
| Find places and routes | Search locations, resolve coordinates, and display driving routes. |
| Understand location quality | See stale-location states, missing-GPS feedback, and accuracy warnings. |
| Recover from interruptions | Restore trip context after a reload and resynchronize after reconnecting. |
| Control the trip | Let the host start and end the journey, with server-side authorization. |

## Trip flow

1. **Sign in** with Google.
2. **Create a group trip** with a starting point, destination, and vehicle details.
3. **Share the trip code** so other participants can join.
4. **Start from the lobby** when the group is ready.
5. **Follow the live map** and open the member list to inspect individual vehicles.
6. **End the trip** using the host controls.

## Architecture

```mermaid
flowchart LR
    Browser[React application<br/>Leaflet map]
    API[Express API]
    Live[Socket.IO]
    Database[(MongoDB)]
    Redis[(Redis)]
    Google[Google Identity]
    Maps[Nominatim and OSRM]

    Browser <-->|HTTP requests| API
    Browser <-->|Live trip events| Live
    API --> Database
    Live --> Database
    API --> Redis
    Live --> Redis
    API --> Google
    API --> Maps
```

The browser uses HTTP for trip operations and state snapshots, and Socket.IO for live location and membership updates. MongoDB stores durable trip data. Redis supports server sessions and realtime coordination across server instances. Both services are required by the current backend.

Location updates pass validation and authorization checks before entering a bounded write queue. The server commits accepted updates before broadcasting them. The client rejects older versions and animates between received positions without predicting beyond the latest fix.

| Layer | Technologies |
| --- | --- |
| Frontend | React 19, Vite 8, React Router, Leaflet, Lucide |
| Backend | Node.js, Express 5, Socket.IO 4 |
| Persistence | MongoDB, Mongoose 9 |
| Sessions and realtime transport | Redis, ioredis, Socket.IO Redis adapter |
| Identity | Google Identity Services, server-side token verification |
| Map services | OpenStreetMap, Nominatim, OSRM |
| Automated tests | Vitest, Socket.IO clients, isolated MongoDB replica sets |

## Getting started

### 1. Prerequisites

- **Node.js 22.12 or newer** and npm.
- **MongoDB with transaction support:** a replica set, a sharded cluster, or a compatible Atlas deployment. A standalone local MongoDB instance is insufficient.
- **A reachable Redis instance.** Redis is required for authentication and realtime operation.
- **A Google OAuth client ID** configured as a Web application.

### 2. Clone and install

```bash
git clone https://github.com/Mohammed-Shazeb/convoy-map.git
cd convoy-map
npm ci --prefix backend
npm ci --prefix frontend
```

### 3. Configure the environment

Create `backend/.env` and `frontend/.env` using their respective `.env.example` files as a starting point.

**Backend — `backend/.env`**

```dotenv
PORT=9080
MONGO_URI=mongodb://127.0.0.1:27017/convoymap?replicaSet=rs0
REDIS_URL=redis://127.0.0.1:6379
GOOGLE_CLIENT_ID=your_google_web_client_id.apps.googleusercontent.com
FRONTEND_URL=http://localhost:5173
```

The MongoDB example assumes an initialized local replica set named `rs0`. Substitute your deployment's connection string when using Atlas or another replica-set name. Use your provider's TLS connection URL for hosted Redis when required.

**Frontend — `frontend/.env`**

```dotenv
VITE_API_BASE_URL=http://localhost:9080/api
VITE_SOCKET_URL=http://localhost:9080
VITE_GOOGLE_CLIENT_ID=your_google_web_client_id.apps.googleusercontent.com
```

Use the same Google client ID in both files. Add `http://localhost:5173` to the client's **Authorized JavaScript origins** in Google Cloud Console. If you use another frontend origin, register that exact origin and update `FRONTEND_URL`. Origins contain the scheme, hostname, and port, without a route such as `/login`.

Keep database credentials and session tokens out of version control. Frontend `VITE_` values are visible in the browser and must not contain secrets.

### 4. Prepare the database

The backend checks for required unique indexes and membership fields at startup. From the `backend` directory, inspect the database first:

```bash
cd backend
node scripts/migrate-security.js --check
```

For an existing database, take a backup and stop all application instances before applying the migration. For a fresh development database, apply it before starting the backend:

```bash
node scripts/migrate-security.js --apply --maintenance
```

The migration creates the required indexes and fills missing security fields. If duplicate trip codes or memberships exist, it stops and reports the problem rather than deleting records.

### 5. Run the application

Open two terminals at the repository root.

**Terminal 1 — backend**

```bash
cd backend
npm run dev
```

**Terminal 2 — frontend**

```bash
cd frontend
npm run dev
```

Open [localhost:5173](http://localhost:5173). The backend listens on port `9080` by default. Its [health endpoint](http://localhost:9080/healthz) returns HTTP `200` when the database, Redis, and realtime service are ready, or `503` when they are unavailable.

## Development and verification

Run these commands from the repository root:

| Command | Purpose |
| --- | --- |
| `npm test --prefix backend` | Run security, lifecycle, telemetry, and client regression tests. |
| `npm run lint --prefix frontend` | Check frontend code quality and React hook usage. |
| `npm run build --prefix frontend` | Create the frontend production build in `frontend/dist`. |
| `npm run preview --prefix frontend` | Preview the built frontend locally. |
| `npm start --prefix backend` | Run the backend without the development watcher. |

The recorded local verification on **9 November 2026** passed **400 tests across 15 suites**, plus frontend lint and the production build. Integration tests start an isolated MongoDB replica set and require local process and networking access. MongoDB test binaries may need to download on the first run.

For authenticated load testing, use [`load-telemetry.mjs`](backend/scripts/load-telemetry.mjs) with disposable test trips and valid member sessions. Setup instructions and the limits of those measurements appear in [TRACKING_VALIDATION.md](TRACKING_VALIDATION.md).

## Deployment considerations

- Serve the application over **HTTPS** so browser location access and production session cookies work correctly.
- For a single origin, build the frontend and set `SERVE_FRONTEND=true` on the Node server. Keep `frontend/dist` alongside `backend`. The build maps missing or loopback endpoints to `/api` and the current Socket.IO origin. For a separate backend, supply its HTTPS API and Socket.IO URLs at build time.
- Set `NODE_ENV=production` and `FRONTEND_URL` to the exact HTTPS frontend origin without a trailing slash. Register that origin with Google before testing sign-in.
- Keep the frontend and API on a compatible same-site deployment for the current `SameSite=Lax` session cookies. Independently hosted cross-site domains need a deliberate authentication configuration review.
- Use a transaction-capable MongoDB deployment, required indexes, and a reliable Redis service. Monitor `/healthz` and restart unhealthy backend instances after restoring their dependencies.
- Verify location accuracy, network recovery, and background or locked-screen behavior on physical phones. Mobile browsers may suspend a background page, so continuous background tracking is not guaranteed.
- Plan provider capacity for map tiles, geocoding, and routing. The project currently uses public mapping services.

## Repository structure

```text
convoy-map/
├── backend/
│   ├── controllers/          # Authentication, trips, and location ingestion
│   ├── middleware/           # Authorization, rate limits, and errors
│   ├── models/               # User, trip, and vehicle schemas
│   ├── routes/               # HTTP endpoints
│   ├── scripts/              # Security migration and authenticated load test
│   ├── services/             # Map providers and realtime coordination
│   ├── tests/                # Unit, transport, and persistence tests
│   └── server.js             # Startup, readiness, and Socket.IO handlers
├── frontend/
│   └── src/
│       ├── components/       # Shared components and moving map markers
│       ├── pages/            # Home, create, join, lobby, and live trip screens
│       ├── services/         # HTTP and Socket.IO clients
│       └── utils/            # Location ordering, recovery, and trip state
├── docs/images/              # Documentation assets
└── TRACKING_VALIDATION.md    # Verification results and device acceptance checks
```

## Documentation

| Guide | Contents |
| --- | --- |
| [Tracking validation](TRACKING_VALIDATION.md) | Current tracking behavior, verification results, load testing, and device acceptance checks. |
| [Project context](CONTEXT.md) | Architecture notes, model descriptions, and an implementation file index. |
| [Interface context](UI_CONTEXT.md) | Screen layouts, interaction states, and UI conventions. |

The context guides are reference snapshots. Consult the current source and tracking validation guide when implementation details differ.

## License

The backend package declares the **ISC** license. A standalone repository license file has not yet been added.
