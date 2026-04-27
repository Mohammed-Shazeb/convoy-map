import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import './CreateTripPage.css';
import {
  ArrowLeft,
  Bike,
  Car,
  Check,
  Copy,
  MapPin,
  Navigation,
  Play,
  User as UserIcon,
  Users,
} from 'lucide-react';
import convoyLogo from '../assets/convoy-logo.png';
import { createTrip, reverseGeocode, searchLocations, startTrip } from '../services/api.js';

const AUTH_TOKEN_KEY = 'convoy_google_credential';
const CREATE_TRIP_DRAFT_KEY = 'convoy_create_trip_draft';

function LocationInput({
  icon,
  placeholder,
  value,
  onChange,
  suggestions = [],
  isLoading = false,
  showSuggestions = false,
  onSuggestionSelect,
  onUseCurrentLocation,
  onFocus,
  onBlur,
}) {
  return (
    <div
      className={`create-page__input-wrap ${
        showSuggestions ? 'create-page__input-wrap--suggestions-open' : ''
      }`}
    >
      <div className="create-page__icon">{icon}</div>
      <input
        type="text"
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        onBlur={onBlur}
        className="create-page__input"
      />

      {showSuggestions && (
        <div className="create-page__suggestions-dropdown">
          {onUseCurrentLocation && (
            <button
              type="button"
              onClick={onUseCurrentLocation}
              className="create-page__suggestion-item create-page__suggestion-item--current-location"
            >
              <span>📍 Use current location</span>
              {isLoading && <span className="create-page__suggestion-loading">...</span>}
            </button>
          )}

          {suggestions.length > 0 && (
            <>
              <div className="create-page__suggestion-divider" />
              {suggestions.map((suggestion, index) => (
                <button
                  key={index}
                  type="button"
                  onClick={() => onSuggestionSelect(suggestion)}
                  className="create-page__suggestion-item"
                >
                  <span className="create-page__suggestion-label">{suggestion.label}</span>
                  {suggestion.city || suggestion.country ? (
                    <span className="create-page__suggestion-meta">
                      {[suggestion.city, suggestion.country].filter(Boolean).join(' • ')}
                    </span>
                  ) : null}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ModeCard({ icon, label, selected, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`create-page__mode-card ${selected ? 'create-page__mode-card--selected' : ''}`}
    >
      <div style={{ color: selected ? 'hsl(var(--primary))' : 'hsl(var(--muted-foreground))' }}>{icon}</div>
      <span
        className="create-page__mode-label"
        style={{ color: selected ? 'hsl(var(--accent-foreground))' : 'hsl(var(--card-foreground))' }}
      >
        {label}
      </span>
    </button>
  );
}

function VehicleChip({ icon, label, selected, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`create-page__vehicle-chip ${selected ? 'create-page__vehicle-chip--selected' : ''}`}
    >
      {icon}
      {label}
    </button>
  );
}

function CreateTripPage() {
  const navigate = useNavigate();

  const defaultForm = {
    username: localStorage.getItem('convoy_username') || '',
    source: '',
    destination: '',
    vehicleName: '',
    tripMode: '',
    vehicleType: 'car',
  };

  const [form, setForm] = useState(() => {
    const savedDraft = localStorage.getItem(CREATE_TRIP_DRAFT_KEY);
    if (!savedDraft) return defaultForm;
    try {
      return { ...defaultForm, ...JSON.parse(savedDraft) };
    } catch {
      console.warn('Failed to parse draft, clearing it');
      localStorage.removeItem(CREATE_TRIP_DRAFT_KEY);
      return defaultForm;
    }
  });

  const [typedSourceText, setTypedSourceText] = useState(form.source);
  const [typedDestinationText, setTypedDestinationText] = useState(form.destination);
  const [selectedSourceCoordinates, setSelectedSourceCoordinates] = useState(null);
  const [selectedDestinationCoordinates, setSelectedDestinationCoordinates] = useState(null);
  const [sourceSuggestionList, setSourceSuggestionList] = useState([]);
  const [destinationSuggestionList, setDestinationSuggestionList] = useState([]);
  const [activeSuggestionField, setActiveSuggestionField] = useState(null);
  const [loadingFlags, setLoadingFlags] = useState({ source: false, destination: false });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [createdTrip, setCreatedTrip] = useState(null);
  const [tripGenerated, setTripGenerated] = useState(false);
  const [copied, setCopied] = useState(false);
  const [currentLocationStatus, setCurrentLocationStatus] = useState('idle');
  const [currentLocationUpdatedAt, setCurrentLocationUpdatedAt] = useState(null);
  const suggestionCacheRef = useRef(new Map());

  // Persist draft locally for accidental refresh protection
  useEffect(() => {
    localStorage.setItem(CREATE_TRIP_DRAFT_KEY, JSON.stringify(form));
  }, [form]);

  // Warn on refresh when data is filled
  useEffect(() => {
    const hasUnsavedFormData =
      Boolean(form.username?.trim()) ||
      Boolean(form.source?.trim()) ||
      Boolean(form.destination?.trim()) ||
      Boolean(form.vehicleName?.trim()) ||
      Boolean(form.tripMode);

    const handleBeforeUnload = (event) => {
      if (!hasUnsavedFormData || createdTrip) return;
      event.preventDefault();
      event.returnValue = '';
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [form, createdTrip]);

  const handleGenerate = async () => {
    if (!localStorage.getItem(AUTH_TOKEN_KEY)) {
      setError('Please sign in with Google first.');
      return;
    }

    setError('');
    setLoading(true);

    try {
      localStorage.setItem('convoy_username', form.username.trim());
      const data = await createTrip({
        username: form.username.trim(),
        source: form.source.trim(),
        destination: form.destination.trim(),
        tripMode: form.tripMode,
        vehicleName: form.vehicleName.trim(),
        vehicleType: form.vehicleType,
      });

      setCreatedTrip(data);
      setTripGenerated(true);

      if (form.tripMode === 'solo') {
        localStorage.removeItem(CREATE_TRIP_DRAFT_KEY);
        navigate(`/trip/${data.tripId}`, {
          state: {
            tripId: data.tripId,
            userId: data.userId,
            tripCode: data.tripCode || null,
            source: form.source,
            destination: form.destination,
            sourceCoordinates: selectedSourceCoordinates,
            destinationCoordinates: selectedDestinationCoordinates,
            tripMode: form.tripMode,
          },
        });
      }
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setLoading(false);
    }
  };

  const onSubmit = async (event) => {
    event.preventDefault();

    if (!localStorage.getItem(AUTH_TOKEN_KEY)) {
      setError('Please sign in with Google first.');
      return;
    }

    if (form.tripMode === 'group' && !tripGenerated) {
      await handleGenerate();
      return;
    }

    if (createdTrip) {
      if (form.tripMode === 'group') {
        await startTrip(createdTrip.tripId, { userId: createdTrip.userId });
      }

      localStorage.removeItem(CREATE_TRIP_DRAFT_KEY);

      navigate(`/trip/${createdTrip.tripId}`, {
        state: {
          tripId: createdTrip.tripId,
          userId: createdTrip.userId,
          tripCode: createdTrip.tripCode || null,
          source: form.source,
          destination: form.destination,
          sourceCoordinates: selectedSourceCoordinates,
          destinationCoordinates: selectedDestinationCoordinates,
          tripMode: form.tripMode,
          isHost: true,
          hasStarted: true,
        },
      });
    }
  };

  const handleCopy = async () => {
    if (!createdTrip?.tripCode) return;
    await navigator.clipboard.writeText(createdTrip.tripCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Debounce search for source suggestions
  useEffect(() => {
    const query = typedSourceText.trim();
    const isSourceLocked = selectedSourceCoordinates && query === form.source.trim();

    if (query.length < 3 || isSourceLocked) {
      setSourceSuggestionList([]);
      return undefined;
    }

    const cacheKey = query.toLowerCase();
    if (suggestionCacheRef.current.has(cacheKey)) {
      setSourceSuggestionList(suggestionCacheRef.current.get(cacheKey));
      return undefined;
    }

    setLoadingFlags((prev) => ({ ...prev, source: true }));

    const timeoutId = setTimeout(async () => {
      try {
        const results = (await searchLocations(query)) || [];
        suggestionCacheRef.current.set(cacheKey, results);
        setSourceSuggestionList(results);
      } catch (err) {
        console.error('Search failed:', err);
        setSourceSuggestionList([]);
      } finally {
        setLoadingFlags((prev) => ({ ...prev, source: false }));
      }
    }, 220);

    return () => clearTimeout(timeoutId);
  }, [typedSourceText, selectedSourceCoordinates, form.source]);

  // Debounce search for destination suggestions
  useEffect(() => {
    const query = typedDestinationText.trim();
    const isDestinationLocked = selectedDestinationCoordinates && query === form.destination.trim();

    if (query.length < 3 || isDestinationLocked) {
      setDestinationSuggestionList([]);
      return undefined;
    }

    const cacheKey = query.toLowerCase();
    if (suggestionCacheRef.current.has(cacheKey)) {
      setDestinationSuggestionList(suggestionCacheRef.current.get(cacheKey));
      return undefined;
    }

    setLoadingFlags((prev) => ({ ...prev, destination: true }));

    const timeoutId = setTimeout(async () => {
      try {
        const results = (await searchLocations(query)) || [];
        suggestionCacheRef.current.set(cacheKey, results);
        setDestinationSuggestionList(results);
      } catch (err) {
        console.error('Destination search failed:', err);
        setDestinationSuggestionList([]);
      } finally {
        setLoadingFlags((prev) => ({ ...prev, destination: false }));
      }
    }, 220);

    return () => clearTimeout(timeoutId);
  }, [typedDestinationText, selectedDestinationCoordinates, form.destination]);

  const handleSelectSourceSuggestion = (suggestion) => {
    setForm((prev) => ({ ...prev, source: suggestion.label }));
    setTypedSourceText(suggestion.label);
    setSelectedSourceCoordinates({ lat: suggestion.lat, lon: suggestion.lon });
    setSourceSuggestionList([]);
    setActiveSuggestionField(null);
  };

  const handleSelectDestinationSuggestion = (suggestion) => {
    setForm((prev) => ({ ...prev, destination: suggestion.label }));
    setTypedDestinationText(suggestion.label);
    setSelectedDestinationCoordinates({ lat: suggestion.lat, lon: suggestion.lon });
    setDestinationSuggestionList([]);
    setActiveSuggestionField(null);
  };

  const handleUseCurrentLocation = () => {
    if (!navigator.geolocation) {
      setError('Geolocation is not supported by your browser');
      setCurrentLocationStatus('failed');
      return;
    }

    setCurrentLocationStatus('resolving');
    setLoadingFlags((prev) => ({ ...prev, source: true }));

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const { latitude, longitude } = position.coords;
        setSelectedSourceCoordinates({ lat: latitude, lon: longitude });

        const fallbackLabel = `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;

        try {
          const resolved = await reverseGeocode(latitude, longitude);
          const label = resolved?.label || fallbackLabel;
          setForm((prev) => ({ ...prev, source: label }));
          setTypedSourceText(label);
          setCurrentLocationStatus('resolved');
          setCurrentLocationUpdatedAt(new Date());
        } catch {
          setForm((prev) => ({ ...prev, source: fallbackLabel }));
          setTypedSourceText(fallbackLabel);
          setCurrentLocationStatus('resolved');
          setCurrentLocationUpdatedAt(new Date());
        } finally {
          setSourceSuggestionList([]);
          setActiveSuggestionField(null);
          setLoadingFlags((prev) => ({ ...prev, source: false }));
        }
      },
      (geoError) => {
        console.error('Geolocation error:', geoError);
        setError('Unable to access location. Please check permissions or enter manually.');
        setCurrentLocationStatus('failed');
        setLoadingFlags((prev) => ({ ...prev, source: false }));
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 10000,
      }
    );
  };

  return (
    
    <div className="create-page">
      <div className="create-page__bg">
        <svg width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
              <path d="M 40 0 L 0 0 0 40" fill="none" stroke="hsl(199 89% 48%)" strokeWidth="0.5" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#grid)" />
          <circle cx="30%" cy="20%" r="60" fill="none" stroke="hsl(152 60% 46%)" strokeWidth="0.8" opacity="0.5" />
          <circle cx="70%" cy="60%" r="90" fill="none" stroke="hsl(199 89% 48%)" strokeWidth="0.8" opacity="0.4" />
          <path
            d="M 10% 80% Q 40% 30% 90% 50%"
            fill="none"
            stroke="hsl(199 89% 48%)"
            strokeWidth="1"
            strokeDasharray="6 4"
            opacity="0.3"
          />
        </svg>
      </div>

      <div className="create-page__content">
        <header className="create-page__header animate-fade-in">
          <button onClick={() => navigate('/')} className="create-page__back" type="button">
            <ArrowLeft size={18} />
          </button>
          <img src={convoyLogo} alt="Convoy logo" className="create-page__logo" />
          <h1 className="create-page__title">Create Trip</h1>
        </header>

        <form onSubmit={onSubmit} className="contents">
          <div
            className="create-page__fields animate-fade-in"
            style={{ animationDelay: '0.1s', animationFillMode: 'both' }}
          >
            <LocationInput
              icon={<UserIcon size={18} color="hsl(var(--primary))" />}
              placeholder="Enter your username"
              value={form.username}
              onChange={(value) => setForm((prev) => ({ ...prev, username: value }))}
            />
            <LocationInput
              icon={<MapPin size={18} color="hsl(var(--secondary))" />}
              placeholder="Enter starting location"
              value={form.source}
              onChange={(value) => {
                setForm((prev) => ({ ...prev, source: value }));
                setTypedSourceText(value);
                setSelectedSourceCoordinates(null);
              }}
              suggestions={sourceSuggestionList}
              isLoading={loadingFlags.source}
              showSuggestions={
                activeSuggestionField === 'source' &&
                typedSourceText.trim().length >= 3 &&
                sourceSuggestionList.length > 0
              }
              onSuggestionSelect={handleSelectSourceSuggestion}
              onUseCurrentLocation={handleUseCurrentLocation}
              onFocus={() => setActiveSuggestionField('source')}
              onBlur={() =>
                setTimeout(
                  () => setActiveSuggestionField((current) => (current === 'source' ? null : current)),
                  120
                )
              }
            />
            {currentLocationStatus === 'resolving' ? (
              <p className="create-page__location-status">Detecting your current location...</p>
            ) : null}
            {currentLocationStatus === 'resolved' && currentLocationUpdatedAt ? (
              <p className="create-page__location-status create-page__location-status--ok">
                Current location locked at {currentLocationUpdatedAt.toLocaleTimeString()}.
              </p>
            ) : null}
            {currentLocationStatus === 'failed' ? (
              <p className="create-page__location-status create-page__location-status--error">
                Could not lock your location. Allow location permission and try again.
              </p>
            ) : null}
            <div className="create-page__divider">
              <div className="create-page__divider-line" />
            </div>
            <LocationInput
              icon={<Navigation size={18} color="hsl(var(--primary))" />}
              placeholder="Enter destination"
              value={form.destination}
              onChange={(value) => {
                setForm((prev) => ({ ...prev, destination: value }));
                setTypedDestinationText(value);
                setSelectedDestinationCoordinates(null);
              }}
              suggestions={destinationSuggestionList}
              isLoading={loadingFlags.destination}
              showSuggestions={
                activeSuggestionField === 'destination' &&
                typedDestinationText.trim().length >= 3 &&
                destinationSuggestionList.length > 0
              }
              onSuggestionSelect={handleSelectDestinationSuggestion}
              onFocus={() => setActiveSuggestionField('destination')}
              onBlur={() =>
                setTimeout(
                  () => setActiveSuggestionField((current) => (current === 'destination' ? null : current)),
                  120
                )
              }
            />
            <LocationInput
              icon={<Car size={18} color="hsl(var(--muted-foreground))" />}
              placeholder="Enter vehicle name"
              value={form.vehicleName}
              onChange={(value) => setForm((prev) => ({ ...prev, vehicleName: value }))}
            />
          </div>

          <div
            className="create-page__group animate-fade-in"
            style={{ animationDelay: '0.2s', animationFillMode: 'both' }}
          >
            <p className="create-page__group-title">Travel Mode</p>
            <div className="create-page__mode-grid">
              <ModeCard
                icon={<UserIcon size={22} />}
                label="Solo Trip"
                selected={form.tripMode === 'solo'}
                onClick={() => {
                  setForm((prev) => ({ ...prev, tripMode: 'solo' }));
                  setTripGenerated(false);
                  setCreatedTrip(null);
                }}
              />
              <ModeCard
                icon={<Users size={22} />}
                label="Group Trip"
                selected={form.tripMode === 'group'}
                onClick={() => {
                  setForm((prev) => ({ ...prev, tripMode: 'group' }));
                  setTripGenerated(false);
                  setCreatedTrip(null);
                }}
              />
            </div>
          </div>

          {form.tripMode ? (
            <div className="create-page__group animate-scale-in">
              <div>
                <p className="create-page__group-title">Vehicle Type</p>
                <div className="create-page__vehicle-row">
                  <VehicleChip
                    icon={<Car size={18} />}
                    label="Car"
                    selected={form.vehicleType === 'car'}
                    onClick={() => setForm((prev) => ({ ...prev, vehicleType: 'car' }))}
                  />
                  <VehicleChip
                    icon={<Bike size={18} />}
                    label="Bike"
                    selected={form.vehicleType === 'bike'}
                    onClick={() => setForm((prev) => ({ ...prev, vehicleType: 'bike' }))}
                  />
                </div>
              </div>

              {error ? <p className="error">{error}</p> : null}

              {!tripGenerated ? (
                <button
                  type="button"
                  onClick={handleGenerate}
                  disabled={loading || !form.tripMode}
                  className="create-page__button create-page__button--primary"
                >
                  {loading ? 'Generating...' : form.tripMode === 'group' ? 'Generate Trip' : 'Prepare Solo Trip'}
                </button>
              ) : null}
            </div>
          ) : null}

          {tripGenerated && form.tripMode === 'group' && createdTrip ? (
            <div className="create-page__group animate-slide-up">
              <div className="create-page__trip-box">
                <p className="create-page__trip-label">Trip Code</p>
                <p className="create-page__trip-code">{createdTrip.tripCode}</p>
                <button type="button" onClick={handleCopy} className="create-page__copy">
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? 'Copied!' : 'Copy Code'}
                </button>
              </div>

              <div>
                <p className="create-page__members-title">Joined Members (1)</p>
                <div className="create-page__member-list">
                  <div className="create-page__member animate-fade-in">
                    <div className="create-page__member-avatar">
                      {(form.username || 'Y').slice(0, 1).toUpperCase()}
                    </div>
                    <div className="create-page__member-info">
                      <p className="create-page__member-name">{form.username || 'You'}</p>
                      <p className="create-page__member-vehicle">{form.vehicleType}</p>
                    </div>
                    {form.vehicleType === 'car' ? (
                      <Car size={16} color="hsl(var(--muted-foreground))" />
                    ) : (
                      <Bike size={16} color="hsl(var(--muted-foreground))" />
                    )}
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          <div className="create-page__spacer" />

          {(form.tripMode === 'solo' && createdTrip) || tripGenerated ? (
            <div className="create-page__footer animate-slide-up">
              <button className="create-page__button create-page__button--secondary" type="submit">
                <Play size={18} />
                Start Trip
              </button>
            </div>
          ) : null}
        </form>
      </div>
    </div>
  );
}

export default CreateTripPage;
