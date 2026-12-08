# ConvoyMap UI Context

> **Purpose:** Fast-start visual and interaction context for humans and LLMs working on the ConvoyMap frontend.
>
> **Scope:** This describes the current implemented UI in `frontend/src`, not a future design proposal.
>
> **Last reviewed:** 2026-10-27

## 1. Product UI identity

ConvoyMap is a mobile-first real-time convoy tracking interface. The UI combines:

- A map-based travel experience
- Google sign-in
- Trip creation and joining
- Group-trip lobby behavior
- Full-screen live convoy tracking
- Participant status and vehicle information
- Route visualization
- Browser geolocation

The interface feels like a lightweight navigation and travel companion product rather than an enterprise dashboard. It emphasizes:

- Fast actions
- Large touch-friendly controls
- Clear trip status
- Map visibility
- Compact participant information
- Soft, premium card styling
- Real-time status indicators

## 2. UI orientation and layout philosophy

### Primary orientation

The UI is designed primarily for **portrait/mobile orientation**.

The main form screens use a narrow vertical layout:

- Home page: full viewport immersive layout
- Create page: centered narrow portrait form
- Join page: centered narrow portrait form
- Lobby page: centered narrow portrait card stack
- Live trip page: full-screen map with overlays

### Landscape behavior

Landscape screens are supported through responsive sizing, but there is no dedicated landscape-specific redesign. The application generally keeps the same mobile-oriented control hierarchy:

- Forms remain vertically stacked
- The live map continues filling the viewport
- The bottom member sheet remains a bottom sheet
- The top trip information bar remains horizontal
- Floating controls remain over the map

### Desktop behavior

On desktop:

- The home page expands its horizontal padding and hero width
- The create, join, and lobby pages remain narrow and centered
- The live map uses the entire viewport
- There is no desktop sidebar or multi-column dashboard
- Bottom sheets remain constrained and centered where appropriate

### Width constraints

Most non-map pages use a maximum width of approximately `28rem` (448px). This creates a mobile-app-like centered column on larger screens.

The home journey bottom sheet uses a similar constrained width.

The live map page has no narrow page constraint and uses the full viewport.

## 3. Typography

### Font family

The global typeface is **Plus Jakarta Sans**, loaded through Google Fonts in `frontend/src/index.css`.

Fallbacks:

```text
system-ui, sans-serif
```

### Font characteristics

- Rounded modern sans-serif appearance
- Strong readability on small screens
- Heavy headings
- Bold action labels
- Compact muted metadata
- Uppercase tracking for section labels

### Font weights used

The UI commonly uses:

- `400`: regular descriptions and secondary text
- `500`: moderate supporting text
- `600`: labels and metadata
- `700`: headings, buttons, selected labels
- `800`: hero headline, primary actions, trip codes

### Text hierarchy

#### Hero headline

Large, heavy, tightly spaced, responsive with `clamp()`.

Example:

```text
Travel Together,
Even When Apart.
```

#### Page titles

Medium-large, bold, approximately 1.2–1.25rem on form/lobby pages.

#### Section labels

Small, bold, muted, uppercase, with letter spacing around `0.12em`.

#### Supporting copy

Muted or dark gray, approximately 0.75–1rem, with generous line height.

#### Trip codes

Large, bold, blue, and letter-spaced to make sharing and reading easy.

## 4. Color system

The main design tokens are defined in `frontend/src/index.css`.

### Core colors

| Purpose | Current visual treatment |
|---|---|
| Page background | Very light blue-gray |
| Foreground | Dark navy |
| Card background | White |
| Primary | Bright cyan-blue |
| Secondary | Green |
| Muted background | Light gray-blue |
| Muted text | Medium gray |
| Accent | Pale blue |
| Destructive | Bright red |
| Border | Very light gray-blue |

### Important color meanings

- **Blue:** primary actions, active selections, route line, trip codes, current-user accents
- **Green:** successful state, starting point, positive status, secondary actions
- **Red:** errors, destination marker, end-trip action
- **Gray:** inactive, stale, unavailable, or secondary information
- **Amber/purple/teal:** participant marker differentiation

### Participant marker colors

The live page cycles through:

```text
#0ea5e9  blue
#22c55e  green
#f59e0b  amber
#a855f7  purple
#ef4444  red
#14b8a6  teal
```

## 5. Shape language

The UI uses a consistently rounded shape language.

### Common radii

- Small controls: approximately `0.625rem–0.75rem`
- Inputs and buttons: approximately `0.75rem–0.95rem`
- Cards: approximately `1rem–1.25rem`
- Bottom sheets: approximately `1.5rem–1.75rem` top corners
- Pills and status dots: fully rounded

### Borders

Most cards and inputs use a thin light border. Active controls use a stronger primary-colored border.

### Shadows

Cards use soft cyan-tinted shadows rather than harsh black shadows. Hover states increase the shadow depth and slightly raise the element.

## 6. Motion and animation

The UI uses restrained motion to make state changes feel responsive.

### Fade-in

Used on:

- Headers
- Form sections
- Dynamic member rows
- Initial home content

Behavior:

- Starts slightly transparent
- Moves upward approximately 10px
- Ends fully visible

### Slide-up

Used on:

- Home hero inset
- Home journey sheet
- Bottom member sheets

Behavior:

- Starts lower and transparent
- Moves upward into place

### Scale-in

Used on selected create-trip sections and newly displayed content.

### Hover motion

Buttons and cards generally move upward approximately 1px on hover.

### Press motion

Buttons slightly scale down on active press.

### Live pulse

Participant indicators use an expanding pulse animation around a solid colored dot.

### Reduced motion

When `prefers-reduced-motion: reduce` is enabled, global animations and transitions are disabled.

## 7. Global controls and component conventions

### Buttons

Buttons generally use:

- Rounded corners
- Bold labels
- Icon plus text
- Soft shadow
- Hover lift
- Press scale-down
- Disabled opacity

### Inputs

Inputs generally use:

- White or page-background surface
- Left-side icon
- Rounded corners
- Light border
- Soft shadow
- Blue focus ring
- Muted placeholder text

### Cards

Cards generally use:

- White background
- Light border
- Rounded corners
- Soft shadow
- Compact internal padding

### Icons

Icons are provided mostly by `lucide-react`.

Common icon meanings:

- Arrow left: go back
- Arrow right: continue
- Map pin: location
- Navigation: start navigation/trip
- User: identity/name
- Users: participants/group
- Car: car vehicle type
- Bike: bike vehicle type
- Truck: other/heavy vehicle type
- Copy: copy trip code
- Check: copied/success
- Share: share trip
- Crosshair: center map
- Power: end trip
- Sun/moon: map theme
- Chevron up/down: expand/collapse bottom sheet
- Clock: lobby status
- Wifi-off: live connection lost
- Map-pin-off: geolocation blocked/unavailable

## 8. Home page UI

Implemented in:

- `frontend/src/pages/HomePage.jsx`
- `frontend/src/pages/HomePage.css`

### Composition

The home page is a full-screen immersive landing screen with:

1. Full-screen decorative map
2. Gradient readability overlays
3. Top brand/auth bar
4. Hero message
5. Start and join actions
6. Optional journey configuration bottom sheet

### Background map

The decorative map:

- Uses Leaflet
- Uses a light Esri Light Gray Canvas tile layer (no API key; CARTO now watermarks keyless tiles)
- Centers around Delhi-area coordinates
- Uses a zoom around 13
- Hides default zoom controls
- Hides attribution controls
- Draws a dashed cyan route
- Displays three decorative vehicles: `You`, `Alex`, and `Sam`

Vehicle markers are circular colored markers with white borders, vehicle icons, labels, and soft shadows.

### Map readability overlays

The map has:

- Top background fade
- Bottom background fade
- Left-side background fade

These overlays create a readable dark/text area without removing the map atmosphere.

### Top bar

The top bar contains:

- Rounded Convoy logo chip on the left
- `Convoy` brand text
- Authentication action on the right

Signed-out states:

- Google sign-in button when configured
- `Sign-in unavailable` label when Google configuration is missing

Signed-in state:

```text
Log out
```

The logo is clickable and returns to the home route.

### Hero content

The hero displays:

Badge:

```text
[map pin] Real-time tracking
```

Headline:

```text
Travel Together,
Even When Apart.
```

The second line is blue.

Description:

```text
Track your crew in real time. Share routes, stay connected, and never lose your convoy again.
```

Primary action:

```text
[sparkles] Start Journey [arrow]
```

Secondary action:

```text
[play] Join Trip
```

Both main actions require authentication.

Authentication helper text:

```text
Sign in with Google to create or join trips
```

or:

```text
Signed in as [name]
```

### Start Journey sheet

The Start Journey action opens a bottom sheet with:

- Translucent darkened backdrop
- Rounded top corners
- Blur effect
- Small horizontal handle
- Username input
- Travel Mode selector
- Primary create/start button
- Secondary join button

Fields:

```text
YOUR NAME
Enter username
```

Travel mode:

```text
[user] Solo
[users] Group
```

The primary action changes based on mode:

```text
Solo  → Start Trip
Group → Generate Trip
```

The secondary action is:

```text
[play] Join Trip
```

## 9. Create Trip page UI

Implemented in:

- `frontend/src/pages/CreateTripPage.jsx`
- `frontend/src/pages/CreateTripPage.css`

### Orientation and container

The create page is a portrait-oriented, narrow, vertically scrollable form. It is centered on larger screens and remains approximately 28rem wide.

### Header

Contains:

- Back button
- Convoy logo
- Title: `Create Trip`

### Location inputs

The form contains source and destination location inputs connected visually by a vertical divider.

Source field:

- Map-pin icon
- Location text input
- Autocomplete dropdown
- Current-location option

Destination field:

- Map-pin icon
- Location text input
- Autocomplete dropdown

### Location suggestions

Suggestion dropdowns are white, rounded, bordered, shadowed, and scrollable.

Each suggestion can display:

- Full location label
- City
- Country

The source dropdown may display:

```text
📍 Use current location
```

Loading is represented by:

```text
...
```

### Current location behavior

When using browser geolocation, the page may show:

```text
Detecting your current location...
```

On success, a green status appears.

On failure, a red error appears:

```text
Unable to access location. Please check permissions or enter manually.
```

### Travel mode

Section label:

```text
Travel Mode
```

Two large cards:

```text
[user icon] Solo
[users icon] Group
```

Selected card:

- Blue border
- Pale blue background
- Blue icon
- Raised shadow

### Vehicle type

Section label:

```text
Vehicle Type
```

Selectable chips include vehicle choices such as:

- Car
- Bike
- Other/truck

The selected chip uses primary blue styling.

### Submission

The primary create button is full width and blue. Its label depends on mode:

```text
Generate Trip
```

```text
Start Solo Trip
```

or a loading state:

```text
Generating...
```

Validation messages appear inline in red with `role="alert"`.

### After creating

The create page no longer renders a generated-trip card itself. On success it saves the trip session and navigates:

- Group trip → `/trip/:tripId/lobby` (trip code, member list, host start control)
- Solo trip → `/trip/:tripId` (live map)

## 10. Join Trip page UI

Implemented in:

- `frontend/src/pages/JoinTripPage.jsx`
- `frontend/src/pages/JoinTripPage.css`

### Header

Contains:

- Back arrow
- Title: `Join a Trip`

### Form inputs

Inputs:

```text
Enter your username
Enter trip code
Enter vehicle name
```

The inputs use:

- Left-side icons
- Rounded white surfaces
- Thin borders
- Soft shadows
- Blue focus rings

The trip code is automatically uppercased.

### Trip lookup preview

After enough trip-code characters are typed, a lookup preview appears.

Loading text:

```text
Looking up trip...
```

Successful preview rows:

```text
From
[source]

Destination
[destination]

Participants
[count] in convoy
```

Errors are displayed inline in red.

### Vehicle selector

Section title:

```text
Your Vehicle
```

Selectable options:

- Car
- Bike
- Truck/other

Each option has an icon and label. Selected options receive blue borders and pale blue backgrounds.

### Join button

Default:

```text
Join Trip [arrow]
```

Loading:

```text
Joining... [arrow]
```

### After joining

Join no longer renders an inline lobby. A successful join persists a per-trip session and navigates to `/trip/:tripId/lobby` for a group trip that has not started, or straight to `/trip/:tripId` when the trip is already live.

## 11. Lobby page

Implemented in:

- `frontend/src/pages/TripLobbyPage.jsx`
- `frontend/src/pages/TripLobbyPage.css`

This is the single lobby UI, routed at `/trip/:tripId/lobby`. Create and join pages delegate here instead of rendering their own member lists.

### States

- Loading: `Loading trip…` status card while status and participants are fetched.
- Error: error card with `Retry` and `Back home`.
- Ended: `This trip has ended` card with `Back home`.
- Reconnecting: amber banner `Connection lost. Reconnecting… Lobby updates may be delayed.`
- Ready: route, status, and member cards.

### Header

```text
[back] Trip Lobby
```

### Route card

Label:

```text
ROUTE
```

Content:

```text
[source] → [destination]
Code: [trip code] [copy]
```

### Status card

Label:

```text
ROOM STATUS
```

Possible text:

```text
[clock] Waiting for host to start trip
[users] [count] members joined
```

### Members card

Label:

```text
MEMBERS
```

Member rows contain:

- Circular initial avatar
- Username
- Vehicle name/type
- Host icon for the host

Host action:

```text
[play] Start Trip
```

Non-host helper:

```text
You will be redirected to the live map when the host starts the trip.
```

## 12. Live trip map UI

Implemented in:

- `frontend/src/pages/TripLivePage.jsx`
- `frontend/src/pages/TripLivePage.css`

### Orientation

The live trip interface is a full-screen map and works in both portrait and landscape. It does not use a normal document flow layout. All UI elements are positioned as overlays above the map.

### Map

The map:

- Fills the viewport
- Uses a dark CARTO tile layer by default
- Can switch to light CARTO tiles
- Hides standard Leaflet zoom controls
- Displays route, origin, destination, and convoy members

### Map center priority

The map attempts to center on:

1. Current browser location
2. Current user’s stored location
3. Route center
4. Source/destination midpoint
5. Source
6. Destination
7. First known participant position
8. Mumbai fallback center

### Route

The route is a cyan-blue dashed line. It uses OSRM geometry when available and falls back to simpler coordinate lines when necessary.

### Origin marker

Green marker with label:

```text
From
```

Popup:

```text
Starting Point
[source]
[coordinates]
```

### Destination marker

Red marker with label:

```text
To
```

Popup:

```text
Destination
[destination]
[coordinates]
```

### Participant markers

Participant markers are circular colored markers with:

- Username label above
- White border
- Colored body
- White center
- Shadow/glow

If a user is stale/offline, the marker becomes gray.

If a user has no live coordinates, a nearby placeholder position is used and the popup may say:

```text
(waiting for live GPS)
```

### Boot states

Before the map renders, the page restores the trip from route state and the per-trip `localStorage` session, then refetches status, participants, and locations.

- Loading: centered card `Loading trip…` / `Restoring the route, members, and live positions.`
- Error: `Unable to load this trip` with `Retry` and `Back to home`.
- Group trip not started: redirects to the lobby.
- Completed/ended trip: the map is replaced by the ended overlay.

### Connection and geolocation banners

Below the top bar, the page can show stacked amber banners:

```text
[offline icon] Live connection lost. Reconnecting…
[pin-off icon] Location access is blocked, so your convoy can’t see you. Allow location for this site in your browser settings, then reload.
```

The second variant reads `Location isn’t available on this device…` when the device has no geolocation provider. Both are `role="status"` with `aria-live="polite"`.

### Ended overlay

When the host ends the trip (socket `trip-ended` or status polling), a full-screen overlay covers the map:

```text
[power icon]
This trip has ended
The host ended this trip. Live locations have stopped updating.
[Back to home]
```

### Top map bar

The top overlay contains:

1. Back button
2. Route/trip card
3. Participant count badge
4. Map-theme toggle

Route display:

```text
[source] → [destination]
```

Source text is green, destination text is red.

Group trips also show:

```text
[trip code] [copy]
```

The participant badge displays:

```text
[users icon] [count]
```

Theme toggle:

- Sun icon in dark mode
- Moon icon in light mode

## 13. Live member bottom sheet

The live page uses a draggable-style expandable bottom sheet.

### Collapsed state

The map remains mostly visible. The bottom sheet exposes:

- Drag handle
- `Show Members`
- Up-chevron
- Floating Share (group trips with a code), Center, and End (host only) controls

### Expanded state

The sheet slides upward and displays:

- `Hide Members`
- Down-chevron
- Error messages
- Scrollable participant cards

It uses a translucent white background, blur effect, rounded top corners, and an elevated shadow.

### Floating actions

#### Share

```text
[share icon]
Share
```

Uses browser sharing when supported; otherwise copies the trip code. Hidden for solo trips and when no code is available.

#### Center

```text
[crosshair icon]
Center
```

Centers on the current user or device location.

#### End

```text
[power icon]
End
```

Red destructive styling. Only the host can end the trip; other participants do not see this control and would receive `Only the host can end the trip.` if invoked.

### Participant cards

Each card contains:

- Colored circular initial avatar
- Username
- `(You)` tag for current user
- Vehicle icon
- Vehicle name
- Vehicle type
- Distance or availability status
- Speed/status subtext
- Pulsing live indicator

Examples:

```text
Alex
[car] Honda Civic • car
12 km
away
```

Current user:

```text
You
You
60 km/h
```

Stale participant:

```text
Offline
stale
```

Clicking a participant card centers the map on that participant when coordinates are available.

## 14. Error and loading UI

Errors are primarily displayed inline rather than through toast notifications.

Common messages include:

```text
Please sign in with Google first.
```

```text
Please complete all required fields before generating a trip.
```

```text
Please complete all required fields before joining.
```

```text
Unable to access location. Please check permissions or enter manually.
```

```text
Only the host can end the trip.
```

```text
Trip has ended.
```

Loading states include:

```text
Looking up trip...
Joining...
Creating...
Starting...
...
```

Disabled buttons use reduced opacity and disable the pointer cursor.

## 15. Authentication UI states

The UI requires Google authentication before creating or joining trips.

### Signed out

- Google sign-in button appears when configured
- Create/join actions are disabled or produce an inline sign-in message
- Home helper text asks the user to sign in

### Signed in

- Home page displays the signed-in user name
- Logout control appears
- Username fields can be prefilled from the Google profile
- Create and join operations become available

### Google setup missing

The UI stays rendered but displays:

```text
Sign-in unavailable
```

and:

```text
Google sign-in is not configured. Set VITE_GOOGLE_CLIENT_ID in frontend .env.
```

## 16. Persistence and transient UI state

The frontend stores some values in browser local storage:

- Authentication token/profile
- Username
- Create-trip draft

The create page restores incomplete form data after refresh.

Lobby and live pages persist `{ tripId, userId, username, tripCode, source, destination, tripMode, hasStarted, isHost, sourceCoordinates, destinationCoordinates }` per trip in `localStorage` under `convoy_trip_session:<tripId>`. This lets a refresh or a discarded mobile tab rebuild the top bar, share control, host gating, and route before the backend snapshot arrives. The pages then refetch status, participants, and locations; route state remains a first-paint optimization only.

## 17. Accessibility and interaction notes

Current implementation includes:

- Native buttons for interactive controls
- `title` plus matching `aria-label` on map floating actions, copy buttons, back buttons, and the map-theme toggle
- `aria-label` on the home bottom-sheet backdrop and text inputs
- `aria-pressed` on selection controls (trip mode, vehicle type, travel mode)
- `role="alert"` on inline form errors
- `role="status"` / `aria-live="polite"` on loading states, reconnect banners, geolocation warnings, and participant count
- `aria-expanded` on the member sheet toggle
- Visible focus states on text inputs
- Large touch targets
- Reduced-motion support

Current limitations:

- There is no complete keyboard-navigation audit
- There is no dedicated screen-reader content audit
- Leaflet map interactions remain dependent on Leaflet accessibility behavior

## 18. UI limitations and absent screens

The current UI does not include:

- Dedicated profile page
- Dedicated settings page
- Trip history page
- Chat or messaging
- Notifications center
- Admin dashboard
- Desktop sidebar navigation
- Dedicated authentication page
- Persistent trip list
- Route history
- Multi-trip dashboard

Other current facts:

1. The home map uses hard-coded decorative route and vehicle positions.
2. The live map uses dynamic route and participant data.
3. The lobby is routed at `/trip/:tripId/lobby` and is the only lobby UI.
4. The live map uses gray markers and stale labels for offline participants.
5. The interface uses inline error messages instead of toast notifications.
6. Form pages are intentionally narrow even on desktop.
7. The live map is designed as an overlay-driven full-screen experience.

## 19. UI file index

### Application entry and routing

- `frontend/src/main.jsx`: React bootstrap and Google OAuth provider
- `frontend/src/App.jsx`: active route table

### Pages

- `frontend/src/pages/HomePage.jsx`: landing/authentication/start/join entry
- `frontend/src/pages/HomePage.css`: home layout and bottom sheet styling
- `frontend/src/pages/CreateTripPage.jsx`: trip creation form and group creation state
- `frontend/src/pages/CreateTripPage.css`: create form styling
- `frontend/src/pages/JoinTripPage.jsx`: trip-code lookup and join flow
- `frontend/src/pages/JoinTripPage.css`: join form styling
- `frontend/src/pages/TripLobbyPage.jsx`: routed lobby UI (`/trip/:tripId/lobby`)
- `frontend/src/pages/TripLobbyPage.css`: lobby styling
- `frontend/src/pages/TripLivePage.jsx`: live map, participant tracking, reconnect/ended states
- `frontend/src/pages/TripLivePage.css`: live map overlays, banners, and bottom sheet
- `frontend/src/pages/FormPages.css`: shared form styles

### Services and utilities

- `frontend/src/services/api.js`: REST client and browser auth storage
- `frontend/src/services/socket.js`: Socket.IO client factory
- `frontend/src/utils/tripSession.js`: per-trip `localStorage` session save/restore and participant identity resolution
- `frontend/src/utils/auth.js`: authentication presence helper

### Global styling and assets

- `frontend/src/index.css`: design tokens, global typography, shared animations, shared primitives
- `frontend/src/App.css`: shared layout utilities and member styles
- `frontend/src/assets/convoy-logo.png`: logo asset
- `frontend/src/assets/convoy-logo.svg`: alternate logo asset
- `frontend/src/assets/hero.png`: hero image asset
- `frontend/public/favicon.svg`: browser favicon

