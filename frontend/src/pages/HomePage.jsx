import { useEffect, useMemo, useState } from 'react';
import { MapContainer, Marker, Polyline, TileLayer } from 'react-leaflet';
import L from 'leaflet';
import { GoogleLogin } from '@react-oauth/google';
import {
  ArrowRight,
  MapPin,
  Navigation,
  Play,
  Pointer,
  Sparkles,
  User,
  User as UserIcon,
  Users,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import convoyLogo from '../assets/convoy-logo.png';
import {
  getStoredAuthProfile,
  getScopedStorageKey,
  googleLogin,
  logout,
} from '../services/api.js';
import 'leaflet/dist/leaflet.css';
import './HomePage.css';

const ROUTE_COORDS = [
  [28.6139, 77.209],
  [28.6229, 77.219],
  [28.6329, 77.229],
  [28.6429, 77.239],
  [28.6529, 77.249],
];

const VEHICLE_POSITIONS = [
  { pos: [28.6139, 77.209], label: 'You', color: 'hsl(199 89% 48%)' },
  { pos: [28.6329, 77.229], label: 'Alex', color: 'hsl(152 60% 46%)' },
  { pos: [28.6529, 77.249], label: 'Sam', color: 'hsl(45 93% 47%)' },
];

function createVehicleIcon(color, label) {
  return L.divIcon({
    className: 'convoy-marker',
    html: `
      <div style="display:flex;flex-direction:column;align-items:center;filter:drop-shadow(0 2px 6px rgba(0,0,0,0.15))">
        <div style="width:32px;height:32px;border-radius:50%;background:${color};border:2.5px solid white;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,0.12)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.5 2.8C1.4 11.3 1 12.1 1 13v3c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/></svg>
        </div>
        <span style="margin-top:3px;font-size:9px;font-weight:700;color:hsl(210 30% 20%);background:white;padding:1px 5px;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,0.1)">${label}</span>
      </div>
    `,
    iconSize: [36, 48],
    iconAnchor: [18, 48],
  });
}

function HomePage() {
  const navigate = useNavigate();
  const googleClientIdConfigured = Boolean((import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim());
  const usernameKey = getScopedStorageKey('convoy_username');
  const [username, setUsername] = useState(localStorage.getItem(usernameKey) || '');
  const [authProfile, setAuthProfile] = useState(() => getStoredAuthProfile());
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [authError, setAuthError] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [travelMode, setTravelMode] = useState('solo');
  const [mapReady, setMapReady] = useState(false);

  // Cached profile drives UX only; the server authorizes the session cookie.
  const isSignedIn = Boolean(authProfile);

  useEffect(() => {
    const timer = setTimeout(() => setMapReady(true), 250);
    return () => clearTimeout(timer);
  }, []);

  const vehicleIcons = useMemo(
    () => VEHICLE_POSITIONS.map((vehicle) => createVehicleIcon(vehicle.color, vehicle.label)),
    []
  );

  const persistUsername = () => {
    const trimmedUsername = username.trim();
    if (trimmedUsername) {
      localStorage.setItem(usernameKey, trimmedUsername);
    }
    return trimmedUsername;
  };

  const saveAndGo = (path, extraState = {}) => {
    if (!isSignedIn) {
      setAuthError('Please sign in with Google before creating or joining a trip.');
      return;
    }

    const savedUsername = persistUsername();
    navigate(path, {
      state: {
        username: savedUsername,
        ...extraState,
      },
    });
  };

  const handleGoogleSuccess = async (credentialResponse) => {
    if (!credentialResponse?.credential) return;
    try {
      setAuthError('');
      const data = await googleLogin({ credential: credentialResponse.credential });
      setAuthProfile(data.profile);
      if (data.profile?.name) {
        setUsername(data.profile.name);
        localStorage.setItem(getScopedStorageKey('convoy_username'), data.profile.name);
      }
    } catch (err) {
      setAuthError(err.message);
    }
  };

  const handleStartJourney = () => {
    if (!isSignedIn) {
      setAuthError('Please sign in with Google before creating or joining a trip.');
      setSheetOpen(false);
      return;
    }
    setSheetOpen(true);
  };

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    setAuthError('');
    try {
      await logout();
      setAuthProfile(null);
      setSheetOpen(false);
    } catch (err) {
      setAuthError(`Could not log out. Please try again. ${err.message}`);
    } finally {
      setIsLoggingOut(false);
    }
  };

  return (
    <div className="home-page home-page--immersive">
      <div className="home-page__map-shell">
        <div className={`home-page__map-layer ${mapReady ? 'home-page__map-layer--ready' : ''}`}>
          <MapContainer
            center={[28.6329, 77.229]}
            zoom={13}
            zoomControl={false}
            attributionControl={false}
            className="home-page__map"
          >
            <TileLayer
              url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"
              maxNativeZoom={16}
              maxZoom={19}
            />
            <Polyline
              positions={ROUTE_COORDS}
              pathOptions={{
                color: 'hsl(199 89% 48%)',
                weight: 3.5,
                opacity: 0.5,
                dashArray: '8 6',
              }}
            />
            {VEHICLE_POSITIONS.map((vehicle, index) => (
              <Marker key={vehicle.label} position={vehicle.pos} icon={vehicleIcons[index]} />
            ))}
          </MapContainer>

          <div className="home-page__fade home-page__fade--top" />
          <div className="home-page__fade home-page__fade--bottom" />
          <div className="home-page__fade home-page__fade--left" />
        </div>
      </div>

      <div className="home-page__content">
        <header className={`home-page__topbar ${mapReady ? 'animate-fade-in' : ''}`}>
          <div className="home-page__brand-chip" onClick={() => navigate('/')}>
            <img src={convoyLogo} alt="Convoy logo" className="home-page__logo" />
          </div>
          <span className="home-page__brand-name">Convoy</span>
          <div className="home-page__topbar-actions">
            {isSignedIn ? (
              <button type="button" className="home-page__logout" onClick={handleLogout} disabled={isLoggingOut}>
                {isLoggingOut ? 'Logging out…' : 'Log out'}
              </button>
            ) : googleClientIdConfigured ? (
              <GoogleLogin
                onSuccess={handleGoogleSuccess}
                onError={() => setAuthError('Google sign-in failed, try again.')}
                shape="pill"
                size="medium"
                text="continue_with"
              />
            ) : (
              <span className="home-page__signed-in">Sign-in unavailable</span>
            )}
          </div>
        </header>

        <div className="home-page__hero">
          <div className={`home-page__hero-inner ${mapReady ? 'animate-slide-up' : ''}`}>
            <div className="home-page__badge">
              <MapPin size={16} />
              <span>Real-time tracking</span>
            </div>

            <h1 className="home-page__headline">
              Travel Together,
              <br />
              <span>Even When Apart.</span>
            </h1>

            <p className="home-page__subtitle home-page__subtitle--hero">
              Track your crew in real time. Share routes, stay connected, and never lose your convoy again.
            </p>

            <div className="home-page__cta-row">
              <button
                type="button"
                className="home-page__primary-cta"
                onClick={handleStartJourney}
                disabled={!isSignedIn}
              >
                <Sparkles size={15} />
                <span>Start Journey</span>
                <ArrowRight size={14} />
              </button>

              <button
                type="button"
                className="home-page__secondary-cta"
                onClick={() => saveAndGo('/join')}
                disabled={!isSignedIn}
              >
                <Play size={14} className="home-page__secondary-icon" />
                <span>Join Trip</span>
              </button>
            </div>

            <div className="home-page__auth-row">
              {authProfile?.name ? (
                <p className="home-page__auth-note">Signed in as {authProfile.name}</p>
              ) : (
                <p className="home-page__auth-note">Sign in with Google to create or join trips</p>
              )}
              {!googleClientIdConfigured ? (
                <p className="error" style={{ margin: 0 }} role="alert">
                  Google sign-in is not configured. Set VITE_GOOGLE_CLIENT_ID in frontend .env.
                </p>
              ) : null}
              {authError ? <p className="error" style={{ marginTop: '6px' }} role="alert">{authError}</p> : null}
            </div>

          </div>
        </div>
      </div>

      {sheetOpen && isSignedIn ? (
        <div className="home-page__sheet-root">
          <button
            type="button"
            className="home-page__sheet-backdrop"
            aria-label="Close start journey panel"
            onClick={() => setSheetOpen(false)}
          />

          <div className="home-page__sheet animate-slide-up">
            <div className="home-page__sheet-handle" />

            <div className="home-page__field-group">
              <label htmlFor="homepage-username" className="home-page__field-label">
                Your Name
              </label>
              <div className="home-page__input-wrap">
                <User className="home-page__input-icon" size={16} />
                <input
                  id="homepage-username"
                  className="home-page__input"
                  type="text"
                  placeholder="Enter username"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                />
              </div>
            </div>

            <div className="home-page__field-group">
              <p className="home-page__field-label">Travel Mode</p>
              <div className="home-page__segment-row">
                <SegmentButton
                  icon={<UserIcon size={15} />}
                  label="Solo"
                  active={travelMode === 'solo'}
                  onClick={() => setTravelMode('solo')}
                />
                <SegmentButton
                  icon={<Users size={15} />}
                  label="Group"
                  active={travelMode === 'group'}
                  onClick={() => setTravelMode('group')}
                />
              </div>
            </div>

            <div className="home-page__sheet-actions">
              <button
                type="button"
                className="home-page__sheet-primary"
                onClick={() => saveAndGo('/create', { tripMode: travelMode })}
              >
                <Navigation size={15} />
                <span>{travelMode === 'group' ? 'Generate Trip' : 'Start Trip'}</span>
              </button>

              <button
                type="button"
                className="home-page__sheet-secondary"
                onClick={() => saveAndGo('/join')}
              >
                <Play size={15} className="home-page__secondary-icon" />
                <span>Join Trip</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SegmentButton({ icon, label, active, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`home-page__segment ${active ? 'home-page__segment--active' : ''}`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

export default HomePage;
