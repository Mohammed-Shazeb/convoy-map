import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { getParticipants, getTripByCode, joinTrip } from '../services/api.js';
import { createSocket } from '../services/socket.js';
import { ArrowLeft, Car, Bike, Truck, MapPin, Users, Hash, User as UserIcon, ArrowRight } from 'lucide-react';
import { isAuthenticated } from '../utils/auth.js';
import { getJoinTripMissingFields } from '../utils/validation.js';
import './JoinTripPage.css';

function JoinTripPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const initialUsername = useMemo(
    () => location.state?.username || localStorage.getItem('convoy_username') || '',
    [location.state?.username]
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
  const [joinedRoom, setJoinedRoom] = useState(null);
  const [roomParticipants, setRoomParticipants] = useState([]);
  const [showValidation, setShowValidation] = useState(false);
  const debounceRef = useRef(null);
  const socketRef = useRef(null);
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

  useEffect(() => {
    if (!joinedRoom?.tripId) return undefined;

    let mounted = true;

    const bootstrap = async () => {
      try {
        const data = await getParticipants(joinedRoom.tripId);
        if (mounted) setRoomParticipants(data.participants || []);
      } catch {
        // ignore
      }
    };

    bootstrap();

    const socket = createSocket();
    socketRef.current = socket;
    socket.emit('subscribe-lobby', joinedRoom.tripId);

    socket.on('participants-updated', (payload) => {
      if (!payload?.participants) return;
      setRoomParticipants(payload.participants);
    });

    socket.on('trip-started', (payload) => {
      if (!payload?.tripId) return;
      navigate(`/trip/${payload.tripId}`, {
        replace: true,
        state: {
          tripId: payload.tripId,
          userId: joinedRoom.userId,
          tripCode: joinedRoom.tripCode,
          source: joinedRoom.source,
          destination: joinedRoom.destination,
          tripMode: joinedRoom.tripMode || 'group',
          hasStarted: true,
        },
      });
    });

    return () => {
      mounted = false;
      socketRef.current = null;
      socket.disconnect();
    };
  }, [joinedRoom?.tripId, joinedRoom?.destination, joinedRoom?.source, joinedRoom?.tripCode, joinedRoom?.tripMode, joinedRoom?.userId, navigate]);

  const onSubmit = async (event) => {
    event.preventDefault();
    if (joinedRoom) return;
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
      localStorage.setItem('convoy_username', form.username.trim());
      const data = await joinTrip({
        username: form.username.trim(),
        tripCode: form.tripCode.trim().toUpperCase(),
        vehicleName: form.vehicleName.trim(),
        vehicleType: form.vehicleType,
      });

      setJoinedRoom({
        tripId: data.tripId,
        userId: data.userId,
        tripCode: data.tripCode || form.tripCode.trim().toUpperCase(),
        source: data.source,
        destination: data.destination,
        tripMode: data.tripMode,
        hasStarted: Boolean(data.hasStarted),
      });


      setRoomParticipants((prev) => {
        const existing = prev.some((member) => String(member.userId) === String(data.userId));
        if (existing) return prev;

        return [
          ...prev,
          {
            userId: data.userId,
            username: form.username.trim(),
            isHost: false,
            vehicle: data.vehicle || null,
          },
        ];
      });

      setError('');

      if (data.hasStarted) {
        navigate(`/trip/${data.tripId}`, {
          replace: true,
          state: {
            tripId: data.tripId,
            userId: data.userId,
            tripCode: data.tripCode || form.tripCode.trim().toUpperCase(),
            source: data.source,
            destination: data.destination,
            tripMode: data.tripMode,
            hasStarted: true,
          },
        });
        return;
      }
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
          <button onClick={() => navigate('/')} className="join-page__back" type="button">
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
                <p className="error" style={{ marginTop: '0.5rem' }}>{previewError}</p>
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
            <p className="error" style={{ marginTop: '1rem' }}>
              Please complete all required fields to continue.
            </p>
          ) : null}
          {error ? <p className="error" style={{ marginTop: '1rem' }}>{error}</p> : null}

          {joinedRoom ? (
            <div className="join-page__room animate-slide-up">
              <p className="join-page__preview-label">Room Joined</p>
              <div className="join-page__room-row">
                <span className="join-page__room-key">Code</span>
                <span className="join-page__room-value">{joinedRoom.tripCode}</span>
              </div>
              <div className="join-page__room-row">
                <span className="join-page__room-key">Route</span>
                <span className="join-page__room-value">{joinedRoom.source} → {joinedRoom.destination}</span>
              </div>
              <div className="join-page__room-members">
                <p className="join-page__room-members-title">Lobby Members ({roomParticipants.length})</p>
                <div className="join-page__room-member-list">
                  {roomParticipants.map((member) => (
                    <div key={member.userId} className="join-page__room-member">
                      <span className="join-page__room-member-name">{member.username}</span>
                      <span className="join-page__room-member-meta">{member.vehicle?.type || 'member'}</span>
                    </div>
                  ))}
                </div>
                <p className="join-page__room-note">You are in the room lobby. Trip map opens when host starts the trip.</p>
              </div>
            </div>
          ) : null}

          <div className="join-page__spacer" />

          <div className="join-page__footer animate-fade-in" style={{ animationDelay: '0.3s', animationFillMode: 'both' }}>
            <button
              className="join-page__button"
              type="submit"
              disabled={loading || Boolean(joinedRoom) || !isFormValid || !isSignedIn}
            >
              {joinedRoom ? 'Joined' : loading ? 'Joining...' : 'Join Trip'}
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
      className={`join-page__vehicle-option ${selected ? 'join-page__vehicle-option--selected' : ''}`}
    >
      {icon}
      <span className="join-page__vehicle-label">{label}</span>
    </button>
  );
}

export default JoinTripPage;
