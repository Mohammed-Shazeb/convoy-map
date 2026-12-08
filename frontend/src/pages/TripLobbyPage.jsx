import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Clock3, Copy, MapPin, Play, Users } from 'lucide-react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { getParticipants, getScopedStorageKey, getTripStatus, startTrip } from '../services/api.js';
import { createSocket } from '../services/socket.js';
import { getTripSession, resolveCurrentParticipant, saveTripSession } from '../utils/tripSession.js';
import './TripLobbyPage.css';

const STATUS_POLL_MS = 8000;

function TripLobbyPage() {
  const { tripId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const routeState = location.state || {};
  const storedSession = useMemo(() => getTripSession(tripId) || {}, [tripId]);
  const username = useMemo(
    () =>
      routeState.username ||
      storedSession.username ||
      localStorage.getItem(getScopedStorageKey('convoy_username')) ||
      '',
    [routeState.username, storedSession.username]
  );
  const sessionUserId = routeState.userId || storedSession.userId || null;

  const [participants, setParticipants] = useState([]);
  const [tripMeta, setTripMeta] = useState(() => ({
    source: routeState.source || storedSession.source || '',
    destination: routeState.destination || storedSession.destination || '',
    tripCode: routeState.tripCode || storedSession.tripCode || '',
    tripMode: routeState.tripMode || storedSession.tripMode || 'group',
    hasStarted: Boolean(routeState.hasStarted ?? storedSession.hasStarted),
    status: 'active',
    hostId: null,
  }));
  const [loadState, setLoadState] = useState('loading');
  const [loadError, setLoadError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [ended, setEnded] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [connectionState, setConnectionState] = useState('connecting');
  const copyTimerRef = useRef(null);

  const currentParticipant = useMemo(
    () => resolveCurrentParticipant(participants, { userId: sessionUserId, username }),
    [participants, sessionUserId, username]
  );
  const currentUserId = sessionUserId || currentParticipant?.userId || null;
  const isHost = useMemo(() => {
    if (currentParticipant) return Boolean(currentParticipant.isHost);
    if (currentUserId && tripMeta.hostId) return String(tripMeta.hostId) === String(currentUserId);
    return Boolean(routeState.isHost ?? storedSession.isHost);
  }, [currentParticipant, currentUserId, tripMeta.hostId, routeState.isHost, storedSession.isHost]);

  useEffect(() => {
    let active = true;

    const bootstrap = async () => {
      setLoadState('loading');
      setLoadError('');

      try {
        const status = await getTripStatus(tripId);
        if (!active) return;

        const meta = {
          source: status.source || '',
          destination: status.destination || '',
          tripCode: status.tripCode || '',
          tripMode: status.tripMode || 'group',
          hasStarted: Boolean(status.hasStarted),
          status: status.status || 'active',
          hostId: status.hostId || null,
        };

        setTripMeta(meta);
        saveTripSession({ tripId, ...meta });

        if (meta.status !== 'active') {
          setEnded(true);
          setLoadState('ready');
          return;
        }

        if (meta.hasStarted) {
          navigate(`/trip/${tripId}`, { replace: true });
          return;
        }

        const data = await getParticipants(tripId);
        if (!active) return;
        setParticipants(data.participants || []);
        setLoadState('ready');
      } catch (statusError) {
        if (!active) return;
        setLoadError(
          statusError.message === 'Forbidden'
            ? 'You are not a participant in this trip.'
            : statusError.message
        );
        setLoadState('error');
      }
    };

    bootstrap();

    return () => {
      active = false;
    };
  }, [tripId, navigate, reloadToken]);

  useEffect(() => {
    if (loadState !== 'ready' || ended) return;
    saveTripSession({
      tripId,
      userId: currentUserId || undefined,
      username,
      isHost,
      tripCode: tripMeta.tripCode,
      source: tripMeta.source,
      destination: tripMeta.destination,
      tripMode: tripMeta.tripMode,
      hasStarted: tripMeta.hasStarted,
    });
  }, [loadState, ended, tripId, currentUserId, username, isHost, tripMeta]);

  const refreshParticipants = useCallback(async () => {
    try {
      const data = await getParticipants(tripId);
      setParticipants(data.participants || []);
    } catch {
      // The socket will retry on its next reconnect; the initial list remains usable.
    }
  }, [tripId]);

  useEffect(() => {
    if (loadState !== 'ready' || ended) return undefined;

    const socket = createSocket();

    const handleConnect = () => {
      socket.timeout(5000).emit('subscribe-lobby', tripId, (joinError, result) => {
        if (joinError || !result?.ok) {
          setConnectionState('reconnecting');
          return;
        }
        setConnectionState('connected');
        refreshParticipants();
      });
    };
    const handleDisconnect = (reason) => {
      if (reason === 'io client disconnect') return;
      setConnectionState('reconnecting');
    };
    const handleConnectError = () => setConnectionState('reconnecting');
    const handleParticipants = (payload) => {
      if (!payload?.participants) return;
      setParticipants(payload.participants);
    };
    const handleTripStarted = (payload) => {
      if (!payload?.tripId) return;
      navigate(`/trip/${tripId}`, { replace: true });
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('participants-updated', handleParticipants);
    socket.on('trip-started', handleTripStarted);

    if (socket.connected) {
      handleConnect();
    } else {
      setConnectionState('connecting');
    }

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.off('participants-updated', handleParticipants);
      socket.off('trip-started', handleTripStarted);
      socket.disconnect();
    };
  }, [loadState, ended, tripId, navigate, refreshParticipants]);

  useEffect(() => {
    if (loadState !== 'ready' || ended) return undefined;

    const timer = setInterval(async () => {
      try {
        const status = await getTripStatus(tripId);

        if (status.status && status.status !== 'active') {
          setEnded(true);
          return;
        }

        setTripMeta((previous) => ({
          ...previous,
          source: status.source || previous.source,
          destination: status.destination || previous.destination,
          tripCode: status.tripCode || previous.tripCode,
          tripMode: status.tripMode || previous.tripMode,
          hasStarted: Boolean(status.hasStarted),
          hostId: status.hostId || previous.hostId,
        }));

        if (status.hasStarted) {
          navigate(`/trip/${tripId}`, { replace: true });
        }
      } catch {
        // Keep waiting; the next tick retries.
      }
    }, STATUS_POLL_MS);

    return () => clearInterval(timer);
  }, [loadState, ended, tripId, navigate]);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    []
  );

  const handleCopy = async () => {
    if (!tripMeta.tripCode) return;

    try {
      await navigator.clipboard.writeText(tripMeta.tripCode);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy the trip code.');
    }
  };

  const handleStartTrip = async () => {
    if (!currentUserId) {
      setError('Could not verify your membership. Refresh the page and try again.');
      return;
    }

    try {
      setStarting(true);
      setError('');
      await startTrip(tripId, { userId: currentUserId });
      saveTripSession({ tripId, hasStarted: true, isHost: true });
      navigate(`/trip/${tripId}`, { replace: true });
    } catch (startError) {
      setError(startError.message);
    } finally {
      setStarting(false);
    }
  };

  const memberCountLabel = useMemo(() => {
    if (participants.length === 1) return '1 member joined';
    return `${participants.length} members joined`;
  }, [participants.length]);

  const sourceLabel = tripMeta.source || 'Starting Point';
  const destinationLabel = tripMeta.destination || 'Destination';

  return (
    <main className="lobby-page">
      <div className="lobby-page__content">
        <header className="lobby-page__header">
          <button
            type="button"
            className="lobby-page__back"
            onClick={() => navigate('/')}
            aria-label="Back to home"
          >
            <ArrowLeft size={18} />
          </button>
          <h1 className="lobby-page__title">Trip Lobby</h1>
        </header>

        {connectionState === 'reconnecting' && loadState === 'ready' && !ended ? (
          <p className="lobby-page__banner" role="status" aria-live="polite">
            Connection lost. Reconnecting… Lobby updates may be delayed.
          </p>
        ) : null}

        {loadState === 'loading' ? (
          <section className="lobby-page__card lobby-page__loading" role="status" aria-live="polite">
            Loading trip…
          </section>
        ) : null}

        {loadState === 'error' ? (
          <section className="lobby-page__card">
            <p className="error lobby-page__error" role="alert">
              {loadError || 'Unable to load this trip.'}
            </p>
            <div className="lobby-page__actions">
              <button
                type="button"
                className="lobby-page__action"
                onClick={() => setReloadToken((current) => current + 1)}
              >
                Retry
              </button>
              <button
                type="button"
                className="lobby-page__action lobby-page__action--ghost"
                onClick={() => navigate('/')}
              >
                Back home
              </button>
            </div>
          </section>
        ) : null}

        {ended ? (
          <section className="lobby-page__card lobby-page__ended" role="alert">
            <p className="lobby-page__kicker">Room Status</p>
            <h2 className="lobby-page__ended-title">This trip has ended</h2>
            <p className="lobby-page__ended-copy">
              The host ended this trip. The live map is no longer available.
            </p>
            <button
              type="button"
              className="lobby-page__action"
              onClick={() => navigate('/', { replace: true })}
            >
              Back home
            </button>
          </section>
        ) : null}

        {loadState === 'ready' && !ended ? (
          <>
            <section className="lobby-page__card">
              <p className="lobby-page__kicker">Route</p>
              <p className="lobby-page__route">
                <span>{sourceLabel}</span>
                <span className="lobby-page__arrow">→</span>
                <span>{destinationLabel}</span>
              </p>
              {tripMeta.tripCode ? (
                <div className="lobby-page__code-row">
                  <p className="lobby-page__code">Code: {tripMeta.tripCode}</p>
                  <button
                    type="button"
                    className="lobby-page__copy"
                    onClick={handleCopy}
                    aria-label={copied ? 'Trip code copied' : 'Copy trip code'}
                    title="Copy trip code"
                  >
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                  </button>
                </div>
              ) : null}
            </section>

            <section className="lobby-page__card">
              <p className="lobby-page__kicker">Room Status</p>
              <div className="lobby-page__status-row">
                <Clock3 size={16} />
                <span>Waiting for host to start trip</span>
              </div>
              <div className="lobby-page__status-row">
                <Users size={16} />
                <span className="lobby-page__member-count">{memberCountLabel}</span>
              </div>
              {error ? (
                <p className="error lobby-page__error" role="alert">
                  {error}
                </p>
              ) : null}
            </section>

            <section className="lobby-page__card">
              <p className="lobby-page__kicker">Members</p>
              <div className="lobby-page__members">
                {participants.length === 0 ? (
                  <p className="lobby-page__empty">Waiting for the first member to join…</p>
                ) : (
                  participants.map((member) => (
                    <div key={member.userId} className="lobby-page__member">
                      <div className="lobby-page__avatar">
                        {member.username?.slice(0, 1).toUpperCase() || 'U'}
                      </div>
                      <div className="lobby-page__member-text">
                        <p className="lobby-page__member-name">{member.username}</p>
                        <p className="lobby-page__member-meta">
                          {member.vehicle?.vehicleName || 'Vehicle'} • {member.vehicle?.type || 'member'}
                        </p>
                      </div>
                      {member.isHost ? (
                        <MapPin size={14} className="lobby-page__host-icon" role="img" aria-label="Host" />
                      ) : null}
                    </div>
                  ))
                )}
              </div>
            </section>

            {isHost ? (
              <button
                type="button"
                className="lobby-page__start"
                onClick={handleStartTrip}
                disabled={starting}
              >
                <Play size={18} />
                {starting ? 'Starting...' : 'Start Trip'}
              </button>
            ) : (
              <p className="lobby-page__hint">
                You will be redirected to the live map when the host starts the trip.
              </p>
            )}
          </>
        ) : null}
      </div>
    </main>
  );
}

export default TripLobbyPage;
