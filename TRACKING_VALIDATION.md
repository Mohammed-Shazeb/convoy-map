# Live tracking checks

The live map uses reported coordinates without geographical offsets. Members without a fix remain in the member list as “Waiting for GPS”. Nearby or overlapping markers retain their true positions; select a member from the list to inspect them.

Updates use a two-second minimum send interval, one upload in flight per browser with the latest pending fix retained, and a 250 ms server batching delay. These are scheduling settings, not a latency guarantee. The server still commits and rechecks authorization before broadcast. Markers interpolate for 1.9 seconds between known fixes, never extrapolate, and snap on stale or large jumps and with reduced motion enabled. A fresh GPS request every ten seconds also handles stationary devices. Browser location accuracy above 100 m produces a warning.

Locations age out after 25 seconds based on observation time. The app resynchronizes snapshots every ten seconds while visible and after reconnecting. Server-forced disconnects retry with bounded backoff. Expired sessions and removed memberships stop automatic retries and ask the user to sign in again. Backend realtime failures remain fail-closed: restart an unhealthy instance after restoring its dependencies, using the deployment's process supervisor and readiness probes. Do not bypass those checks.

## Automated checks

From `backend`: `npm test`. Includes frontend coordinate/freshness and connection-state regressions, real Socket.IO security tests, and isolated MongoDB transaction tests.

From `frontend`: `npm run lint` and `npm run build`.

Local verification completed on 9 November 2026: 400 tests passed across 15 suites, frontend lint and production build passed, and `git diff --check` passed. Browser checks with simulated trip responses and deterministic GPS verified nearby marker placement, movement, missing-GPS handling, accuracy warnings, stale status, GPS submission, and reconnection after a server-forced disconnect, with no browser runtime errors. Those simulations do not establish physical GPS accuracy or deployed service capacity.

HTTP location uploads time out after 6 seconds and other HTTP requests after 20 seconds, including response-body reads, so a stalled location upload cannot permanently hold the browser's single-upload slot. Timeout, malformed-response and subsequent-recovery cases have regression tests.

## Authenticated load test

The obsolete Artillery scenario used fake credentials, invalid trip IDs and obsolete telemetry keys. Its replacement is `backend/scripts/load-telemetry.mjs`.

Use a disposable staging trip and distinct signed-in members. Store test-only session tokens in a private JSON file outside the repository. Each array entry requires `sessionToken`, `tripId`, numeric `lat`, and numeric `lng`. The script deliberately refuses fake IDs or duplicate tokens. Do not use a real journey: it publishes the specified stationary coordinates.

Run from `backend`:

```powershell
node scripts/load-telemetry.mjs --url http://localhost:9080 --config C:/private/users.local.json --seconds 60
```

The report gives acknowledgement latency percentiles, failures and received events. It does not measure GPS accuracy or phone-to-phone rendering latency. Increase distinct members gradually while monitoring MongoDB and Redis. No production capacity claim follows from the configuration alone.

## Two simulated phones on the deployed app

Two isolated mobile browser contexts used temporary test sessions in one disposable group on Vercel and Render. Each supplied 40 simulated eastbound GPS fixes at half-second intervals. Both clients received 11 remote location events including the initial position. Their final location snapshots matched both supplied endpoints exactly at version 11. The trip was ended and the temporary sessions revoked.

At zoom 16, each of the four marker traces advanced 121 CSS pixels with no reverse steps and a maximum one-pixel step at 50 ms sampling. Moving observations reached the other browser in 1.35–4.02 seconds before animation. Initial observations took up to 9.04 seconds, including setup. The longest measured gap between visible steps was 2.01 seconds or less. This single foreground run does not establish a latency guarantee or physical GPS accuracy.

## Required device acceptance test

Before public rollout, test two physical phones with separate accounts over HTTPS. Create, join, start, move and end a disposable trip. Confirm nearby positions, stationary freshness, GPS denial, low accuracy, loss and restoration of network, session expiry, membership removal, and a locked/backgrounded phone. Measure observation-to-display delay and check both devices recover. Browser suspension and GPS hardware remain outside the application's control; a background web page cannot promise continuous tracking. No physical-device acceptance run or production load test has been performed by these local changes.
