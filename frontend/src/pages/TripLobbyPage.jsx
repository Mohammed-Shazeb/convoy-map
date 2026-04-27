import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Clock3, MapPin, Play, Users } from 'lucide-react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { getParticipants, getTripStatus, startTrip } from '../services/api.js';
import { createSocket } from '../services/socket.js';
import './TripLobbyPage.css';

function TripLobbyPage() {
  const { tripId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state || {};

  const [participants, setParticipants] = useState([]);
  const [tripStatus, setTripStatus] = useState({
    hasStarted: Boolean(state.hasStarted),
    source: state.source || 'Starting Point',
    destination: state.destination || 'Destination',
    tripCode: state.tripCode || '',
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const socketRef = useRef(null);

  const isHost = Boolean(state.isHost);
  const userId = state.userId || null;

  useEffect(() => {
    let mounted = true;

    const bootstrap = async () => {
      try {
        setError('');
        const [statusRes, participantsRes] = await Promise.all([
          getTripStatus(tripId),
          getParticipants(tripId),
        ]);

        if (!mounted) return;

        setTripStatus({
          hasStarted: Boolean(statusRes.hasStarted),
          source: statusRes.source || state.source || 'Starting Point',
          destination: statusRes.destination || state.destination || 'Destination',
          tripCode: statusRes.tripCode || state.tripCode || '',
        });
        setParticipants(participantsRes.participants || []);

        if (statusRes.hasStarted) {
          navigate(`/trip/${tripId}`, {
            replace: true,
            state: {
              tripId,
              userId,
              tripCode: statusRes.tripCode || state.tripCode || null,
              source: statusRes.source || state.source,
              destination: statusRes.destination || state.destination,
              tripMode: statusRes.tripMode || state.tripMode || 'group',
            },
          });
        }
      } catch (syncError) {
        if (!mounted) return;
        setError(syncError.message);
      }
    };

    bootstrap();

    const socket = createSocket();
    socketRef.current = socket;
    socket.emit('subscribe-lobby', tripId);

    socket.on('participants-updated', (payload) => {
      if (!payload?.participants) return;
      setParticipants(payload.participants || []);
    });

    socket.on('trip-started', (payload) => {
      if (!payload?.tripId) return;
      navigate(`/trip/${payload.tripId}`, {
        replace: true,
        state: {
          tripId: payload.tripId,
          userId,
          tripCode: tripStatus.tripCode || state.tripCode || null,
          source: tripStatus.source,
          destination: tripStatus.destination,
          tripMode: 'group',
          hasStarted: true,
        },
      });
    });

    return () => {
      mounted = false;
      socketRef.current = null;
      socket.disconnect();
    };
  }, [tripId, navigate, state.destination, state.source, state.tripCode, state.tripMode, tripStatus.destination, tripStatus.source, tripStatus.tripCode, userId]);

  const handleStartTrip = async () => {
    if (!userId) return;

    try {
      setLoading(true);
      setError('');
      const result = await startTrip(tripId, { userId });

      navigate(`/trip/${tripId}`, {
        replace: true,
        state: {
          tripId,
          userId,
          tripCode: tripStatus.tripCode || state.tripCode || null,
          source: tripStatus.source,
          destination: tripStatus.destination,
          tripMode: 'group',
          hasStarted: Boolean(result.hasStarted),
          isHost: true,
        },
      });
    } catch (startError) {
      setError(startError.message);
    } finally {
      setLoading(false);
    }
  };

  const memberCountLabel = useMemo(() => {
    if (participants.length === 1) return '1 member joined';
    return `${participants.length} members joined`;
  }, [participants.length]);

  return (
    <main className="lobby-page">
      <div className="lobby-page__content">
        <header className="lobby-page__header">
          <button type="button" className="lobby-page__back" onClick={() => navigate('/')}>
            <ArrowLeft size={18} />
          </button>
          <h1 className="lobby-page__title">Trip Lobby</h1>
        </header>

        <section className="lobby-page__card">
          <p className="lobby-page__kicker">Route</p>
          <p className="lobby-page__route">
            <span>{tripStatus.source}</span>
            <span className="lobby-page__arrow">→</span>
            <span>{tripStatus.destination}</span>
          </p>
          {tripStatus.tripCode ? <p className="lobby-page__code">Code: {tripStatus.tripCode}</p> : null}
        </section>

        <section className="lobby-page__card">
          <p className="lobby-page__kicker">Room Status</p>
          <div className="lobby-page__status-row">
            <Clock3 size={16} />
            <span>{tripStatus.hasStarted ? 'Trip started' : 'Waiting for host to start trip'}</span>
          </div>
          <div className="lobby-page__status-row">
            <Users size={16} />
            <span className="lobby-page__member-count">{memberCountLabel}</span>
          </div>
          {error ? <p className="error lobby-page__error">{error}</p> : null}
        </section>

        <section className="lobby-page__card">
          <p className="lobby-page__kicker">Members</p>
          <div className="lobby-page__members">
            {participants.map((member) => (
              <div key={member.userId} className="lobby-page__member">
                <div className="lobby-page__avatar">{member.username?.slice(0, 1).toUpperCase() || 'U'}</div>
                <div className="lobby-page__member-text">
                  <p className="lobby-page__member-name">{member.username}</p>
                  <p className="lobby-page__member-meta">{member.vehicle?.vehicleName || 'Vehicle'} • {member.vehicle?.type || 'member'}</p>
                </div>
                {member.isHost ? <MapPin size={14} className="lobby-page__host-icon" /> : null}
              </div>
            ))}
          </div>
        </section>

        {isHost ? (
          <button type="button" className="lobby-page__start" onClick={handleStartTrip} disabled={loading}>
            <Play size={18} />
            {loading ? 'Starting...' : 'Start Trip'}
          </button>
        ) : (
          <p className="lobby-page__hint">You will be redirected to live map when host starts the trip.</p>
        )}
      </div>
    </main>
  );
}

export default TripLobbyPage;
