import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { getScopedStorageKey, getTripByCode, joinTrip } from '../services/api.js';
import { ArrowLeft, Car, Bike, Truck, MapPin, Users, Hash, User as UserIcon, ArrowRight } from 'lucide-react';
import { isAuthenticated } from '../utils/auth.js';
import { saveTripSession } from '../utils/tripSession.js';
import { getJoinTripMissingFields } from '../utils/validation.js';
import './JoinTripPage.css';

function JoinTripPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const usernameKey = getScopedStorageKey('convoy_username');
  const initialUsername = useMemo(
    () => location.state?.username || localStorage.getItem(usernameKey) || '',
    [location.state?.username, usernameKey]
  );

  const [form, setForm] = useState({
    username: initialUsername,
    tripCode: '',
    vehicleName: '',
    vehicleType: 'car',
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tripPreview, setTripPreview] = useState(null);
  const [previewError, setPreviewError] = useState('');
  const [showValidation, setShowValidation] = useState(false);
  const debounceRef = useRef(null);
  const isSignedIn = isAuthenticated();
  const missingFields = getJoinTripMissingFields(form);
  const isFormValid = missingFields.length === 0;

  useEffect(() => {
    const code = form.tripCode.trim();
    if (code.length < 4) {
      setTripPreview(null);
      setPreviewError('');
      return;
    }
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      try {
        setPreviewError('');
        const data = await getTripByCode(code);
        setTripPreview(data);
      } catch (lookupError) {
        setTripPreview(null);
        setPreviewError(lookupError.message);
      }
    }, 500);
    return () => clearTimeout(debounceRef.current);
  }, [form.tripCode]);

  const onSubmit = async (event) => {
    event.preventDefault();
    setShowValidation(true);

    if (!isSignedIn) {
      setError('Please sign in with Google first.');
      return;
    }

    if (!isFormValid) {
      setError('Please complete all required fields before joining.');
      return;
    }
    setError('');
    setLoading(true);


    try {
      localStorage.setItem(usernameKey, form.username.trim());
      const data = await joinTrip({
        username: form.username.trim(),
        tripCode: form.tripCode.trim().toUpperCase(),
        vehicleName: form.vehicleName.trim(),
        vehicleType: form.vehicleType,
      });

      const tripSession = {
        tripId: data.tripId,
        userId: data.userId,
        tripCode: data.tripCode || form.tripCode.trim().toUpperCase(),
        source: data.source,
        destination: data.destination,
        tripMode: data.tripMode || 'group',
        hasStarted: Boolean(data.hasStarted),
        isHost: false,
        username: form.username.trim(),
      };

      saveTripSession(tripSession);
      setError('');

      navigate(`/trip/${data.tripId}${data.hasStarted ? '' : '/lobby'}`, {
        replace: true,
        state: tripSession,
      });
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="join-page">
      <div className="join-page__bg">
        <svg width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <pattern id="dots" width="24" height="24" patternUnits="userSpaceOnUse">
              <circle cx="12" cy="12" r="1" fill="hsl(199 89% 48%)" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#dots)" />
        </svg>
      </div>

      <div className="join-page__content">
        <header className="join-page__header animate-fade-in">
          <button onClick={() => navigate('/')} className="join-page__back" type="button" aria-label="Back to home">
            <ArrowLeft size={18} />
          </button>
          <h1 className="join-page__title">Join a Trip</h1>
        </header>

        <form onSubmit={onSubmit} className="contents">
          <div className="join-page__fields animate-fade-in" style={{ animationDelay: '0.1s', animationFillMode: 'both' }}>
            <InputField
              icon={<UserIcon size={18} color="hsl(var(--primary))" />}
              placeholder="Enter your username"
              value={form.username}
              onChange={(value) => setForm((prev) => ({ ...prev, username: value }))}
            />
            <InputField
              icon={<Hash size={18} color="hsl(var(--secondary))" />}
              placeholder="Enter trip code"
              value={form.tripCode}
              onChange={(value) => setForm((prev) => ({ ...prev, tripCode: value.toUpperCase() }))}
            />
            <InputField
              icon={<MapPin size={18} color="hsl(var(--primary))" />}
              placeholder="Enter vehicle name"
              value={form.vehicleName}
              onChange={(value) => setForm((prev) => ({ ...prev, vehicleName: value }))}
            />
          </div>

          <div className="join-page__section animate-fade-in" style={{ animationDelay: '0.2s', animationFillMode: 'both' }}>
            <p className="join-page__section-title">Your Vehicle</p>
            <div className="join-page__vehicle-row">
              <VehicleOption icon={<Car size={20} />} label="Car" selected={form.vehicleType === 'car'} onClick={() => setForm((prev) => ({ ...prev, vehicleType: 'car' }))} />
              <VehicleOption icon={<Bike size={20} />} label="Bike" selected={form.vehicleType === 'bike'} onClick={() => setForm((prev) => ({ ...prev, vehicleType: 'bike' }))} />
              <VehicleOption icon={<Truck size={20} />} label="Other" selected={form.vehicleType === 'others'} onClick={() => setForm((prev) => ({ ...prev, vehicleType: 'others' }))} />
            </div>
          </div>

          {form.tripCode.trim().length >= 4 ? (
            <div className="join-page__preview animate-scale-in">
              <p className="join-page__preview-label">Trip Preview</p>
              {previewError ? (
                <p className="error" style={{ marginTop: '0.5rem' }} role="alert">{previewError}</p>
              ) : tripPreview ? (
                <div className="join-page__preview-list">
                  <div className="join-page__preview-item">
                    <div className="join-page__preview-icon">
                      <MapPin size={16} color="hsl(var(--primary))" />
                    </div>
                    <div className="join-page__preview-text">
                      <p className="join-page__preview-kicker">From</p>
                      <p className="join-page__preview-value">{tripPreview.source}</p>
                    </div>
                  </div>
                  <div className="join-page__preview-item">
                    <div className="join-page__preview-icon">
                      <MapPin size={16} color="hsl(var(--secondary))" />
                    </div>
                    <div className="join-page__preview-text">
                      <p className="join-page__preview-kicker">Destination</p>
                      <p className="join-page__preview-value">{tripPreview.destination}</p>
                    </div>
                  </div>
                  <div className="join-page__preview-item">
                    <div className="join-page__preview-icon">
                      <Users size={16} color="hsl(var(--secondary))" />
                    </div>
                    <div className="join-page__preview-text">
                      <p className="join-page__preview-kicker">Participants</p>
                      <p className="join-page__preview-value">{tripPreview.participantCount} in convoy</p>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="join-page__preview-loading">Looking up trip...</p>
              )}
            </div>
          ) : null}

          {showValidation && !isFormValid ? (
            <p className="error" style={{ marginTop: '1rem' }} role="alert">
              Please complete all required fields to continue.
            </p>
          ) : null}
          {error ? <p className="error" style={{ marginTop: '1rem' }} role="alert">{error}</p> : null}

          <div className="join-page__spacer" />

          <div className="join-page__footer animate-fade-in" style={{ animationDelay: '0.3s', animationFillMode: 'both' }}>
            <button
              className="join-page__button"
              type="submit"
              disabled={loading || !isFormValid || !isSignedIn}
            >
              {loading ? 'Joining...' : 'Join Trip'}
              <ArrowRight size={18} />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function InputField({ icon, placeholder, value, onChange }) {
  return (
    <div className="join-page__input-wrap">
      <div className="join-page__icon">{icon}</div>
      <input
        type="text"
        placeholder={placeholder}
        aria-label={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="join-page__input"
      />
    </div>
  );
}

function VehicleOption({ icon, label, selected, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`join-page__vehicle-option ${selected ? 'join-page__vehicle-option--selected' : ''}`}
    >
      {icon}
      <span className="join-page__vehicle-label">{label}</span>
    </button>
  );
}

export default JoinTripPage;
