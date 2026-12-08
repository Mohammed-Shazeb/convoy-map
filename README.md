# ConvoyMap

ConvoyMap is a real-time trip coordination app. Create a trip, share a code, and track your convoy live on a shared map with Socket.io updates.
[video from linkedIn](https://www.linkedin.com/feed/update/urn:li:activity:7471452632818118656/)

For an implementation-oriented architecture, data model, API/event contracts, file index, operational commands, and known caveats, read [CONTEXT.md](./CONTEXT.md) before navigating the source tree. For the visual design, screen layouts, orientation, typography, interaction states, and UI behavior, read [UI_CONTEXT.md](./UI_CONTEXT.md).

## Features
- Google sign-in (ID token based)
- Create solo or group trips
- Join by trip code and wait in a lobby
- Live location updates with throttling and caching
- Real-time participants list via Socket.io
- Map search, routing, and reverse geocoding

## Tech Stack
- Backend: Node.js, Express, MongoDB, Mongoose, Socket.io
- Frontend: React, Vite, React Router, Leaflet
- Auth: Google OAuth (ID token verification)
- Cache (optional): Redis

## Project Structure
- backend: API server and Socket.io
- frontend: React client

## Prerequisites
- Node.js 18+
- MongoDB Atlas or local MongoDB
- Google OAuth Client ID

## Environment Variables

### Backend (backend/.env)
```
PORT=9080
MONGO_URI=mongodb+srv://<user>:<password>@cluster0.example.mongodb.net/?retryWrites=true&w=majority
GOOGLE_CLIENT_ID=<google-client-id>
FRONTEND_URL=http://localhost:5173
# Optional
REDIS_URL=redis://default:<password>@<host>:<port>
```

### Frontend (frontend/.env)
```
VITE_API_BASE_URL=http://localhost:9080/api
VITE_SOCKET_URL=http://localhost:9080
VITE_GOOGLE_CLIENT_ID=<google-client-id>
```

The value of `GOOGLE_CLIENT_ID` and `VITE_GOOGLE_CLIENT_ID` must be the same
Google **Web application** client ID. In Google Cloud Console, add every URL
used to open the frontend under **Authorized JavaScript origins**, including:

```
http://localhost:5173
http://localhost:3000
```

Do not add a path such as `/login`; Google expects the origin only. If Vite
selects another port, add that exact origin and update `FRONTEND_URL` to match.

The backend requires a reachable Redis instance because sessions and Socket.io
use Redis. `REDIS_URL` must be a complete, current connection URL (for example
the TLS URL supplied by your Redis provider). A stale or invalid hostname will
prevent the backend from starting, so the API will not listen on port `9080`.

## Install
From the repo root:

```
cd backend
npm install

cd ../frontend
npm install
```

## Run (Development)
In two terminals:

```
cd backend
npm run dev
```

```
cd frontend
npm run dev
```

The frontend defaults to http://localhost:5173 and the API to http://localhost:9080.

## API Overview
Base URL: /api

- POST /auth/google
- POST /trips/create
- POST /trips/join
- GET  /trips/code/:tripCode
- GET  /trips/:tripId/status
- POST /trips/:tripId/start
- POST /trips/:tripId/end
- POST /trips/:tripId/location
- GET  /trips/:tripId/locations
- GET  /trips/:tripId/participants
- GET  /geocode
- GET  /reverse-geocode
- GET  /route
- GET  /suggest

## Socket Events
Server receives:
- join-trip-room (tripId, userId)
- subscribe-lobby (tripId)
- send-location (payload)

Server emits:
- receive-location
- participants-updated
- trip-started
- trip-ended

## Notes
- MongoDB Atlas requires your IP to be whitelisted in Network Access.
- Rotate any leaked credentials immediately and update your .env.

## License
ISC
