import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bike,
  Car,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Crosshair,
  MapPinOff,
  Moon,
  Power,
  Share2,
  Sun,
  Truck,
  Users,
  WifiOff,
} from 'lucide-react';
import { MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from 'react-leaflet';
import L from 'leaflet';
import MovingMarker from '../components/MovingMarker.jsx';
import { normalizeLocation, mergeLocations, isLocationFresh, SEND_INTERVAL_MS, escapeMarkerLabel } from '../utils/liveTracking.js';
import { bindTripConnection } from '../utils/tripConnection.js';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  endTrip,
  getLiveLocations,
  getParticipants,
  getRoute,
  getRouteByCoords,
  getScopedStorageKey,
  getTripStatus,
  searchLocations,
  updateLocation,
} from '../services/api.js';
import { createSocket } from '../services/socket.js';
import { getTripSession, resolveCurrentParticipant, saveTripSession } from '../utils/tripSession.js';
import 'leaflet/dist/leaflet.css';
import './TripLivePage.css';

const DEFAULT_CENTER = [19.076, 72.8777];
const MEMBER_COLORS = ['#0ea5e9', '#22c55e', '#f59e0b', '#a855f7', '#ef4444', '#14b8a6'];
function validateCoordinates(lat, lng) {
  const latNumber = Number(lat);
  const lngNumber = Number(lng);
  return (
    !Number.isNaN(latNumber) &&
    !Number.isNaN(lngNumber) &&
    latNumber >= -90 &&
    latNumber <= 90 &&
    lngNumber >= -180 &&
    lngNumber <= 180
  );
}

function extractCoordinates(coordObject) {
  if (!coordObject) return null;

  let lat = coordObject.lat ?? coordObject.latitude ?? coordObject.Lat ?? coordObject.Latitude;
  let lng = coordObject.lon ?? coordObject.lng ?? coordObject.longitude ?? coordObject.Lng ?? coordObject.Long ?? coordObject.Longitude;

  if ((lat === undefined || lng === undefined) && coordObject.location) {
    lat = lat ?? coordObject.location.lat ?? coordObject.location.latitude;
    lng = lng ?? coordObject.location.lon ?? coordObject.location.lng ?? coordObject.location.longitude;
  }

  if ((lat === undefined || lng === undefined) && Array.isArray(coordObject.coordinates) && coordObject.coordinates.length >= 2) {
    lng = coordObject.coordinates[0];
    lat = coordObject.coordinates[1];
  }

  if (Array.isArray(coordObject) && coordObject.length >= 2) {
    [lat, lng] = coordObject;
  }

  if (lat !== undefined && lng !== undefined && validateCoordinates(lat, lng)) {
    return [Number(lat), Number(lng)];
  }

  return null;
}

function createVehicleIcon(color, label) {
  return L.divIcon({
    className: 'convoy-marker',
    html: `
      <div style="display:flex;flex-direction:column;align-items:center;pointer-events:auto;">
        <span style="background:hsl(210 30% 12%);color:#fff;font-size:10px;font-weight:700;padding:2px 8px;border-radius:6px;white-space:nowrap;margin-bottom:4px;font-family:'Plus Jakarta Sans',sans-serif;">${escapeMarkerLabel(label)}</span>
        <div style="width:32px;height:32px;border-radius:50%;background:${color};border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;">
          <div style="width:10px;height:10px;border-radius:50%;background:#fff;"></div>
        </div>
      </div>
    `,
    iconSize: [60, 50],
    iconAnchor: [30, 34],
  });
}

function createPinIcon(color, label = '') {
  const labelHtml = label ? `<span style="background:hsl(210 30% 12%);color:#fff;font-size:9px;font-weight:700;padding:1px 6px;border-radius:4px;white-space:nowrap;margin-bottom:3px;font-family:'Plus Jakarta Sans',sans-serif;display:block;">${escapeMarkerLabel(label)}</span>` : '';

  return L.divIcon({
    className: '',
    html: `<div style="display:flex;flex-direction:column;align-items:center;pointer-events:auto;">${labelHtml}<div style="width:18px;height:18px;background:${color};border:3px solid #fff;border-radius:50%;box-shadow:0 0 12px ${color}cc;"></div></div>`,
    iconSize: [24, label ? 36 : 24],
    iconAnchor: [12, label ? 36 : 24],
  });
}

function FlyToTarget({ lat, lng }) {
  const map = useMap();

  useEffect(() => {
    map.flyTo([lat, lng], Math.max(map.getZoom(), 16), { duration: 1 });
  }, [lat, lng, map]);

  return null;
}

function VehicleMarker({ member }) {
  const color = member.isOnline ? member.color : '#9ca3af';
  const icon = useMemo(() => createVehicleIcon(color, member.username), [color, member.username]);
  return (
    <MovingMarker position={member.coords} observedAt={member.observedAt} fresh={member.isOnline} local={member.isYou} icon={icon}>
      <Popup>
        <span className="trip-page__popup-name">{member.username}</span>
        {' - '}{member.vehicle?.type || 'vehicle'}
        {!member.isOnline ? ' • last known location' : ''}
      </Popup>
    </MovingMarker>
  );
}

function haversineKm(from, to) {
  if (!from || !to) return null;

  const toRadians = (value) => (value * Math.PI) / 180;
  const earthRadius = 6371;
  const latDelta = toRadians(to[0] - from[0]);
  const lngDelta = toRadians(to[1] - from[1]);
  const a =
    Math.sin(latDelta / 2) * Math.sin(latDelta / 2) +
    Math.cos(toRadians(from[0])) * Math.cos(toRadians(to[0])) * Math.sin(lngDelta / 2) * Math.sin(lngDelta / 2);

  return Math.round(earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function getVehicleIcon(type) {
  if (type === 'bike') return <Bike size={12} />;
  if (type === 'car') return <Car size={12} />;
  return <Truck size={12} />;
}

function FloatingButton({ icon, label, onClick, variant = 'default' }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`trip-page__fab ${variant === 'destructive' ? 'trip-page__fab--destructive' : ''}`}
    >
      {icon}
    </button>
  );
}

function TripLivePage() {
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
  const [liveLocations, setLiveLocations] = useState([]);
  const [tripMeta, setTripMeta] = useState(() => ({
    source: routeState.source || storedSession.source || '',
    destination: routeState.destination || storedSession.destination || '',
    tripCode: routeState.tripCode || storedSession.tripCode || '',
    tripMode: routeState.tripMode || storedSession.tripMode || 'group',
    hasStarted: routeState.hasStarted ?? storedSession.hasStarted ?? true,
    status: 'active',
    hostId: null,
  }));
  const [bootState, setBootState] = useState('loading');
  const [bootError, setBootError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [ended, setEnded] = useState(false);
  const [error, setError] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [flyTarget, setFlyTarget] = useState(null);
  const centeredTrip = useRef(null);
  const [mapTheme, setMapTheme] = useState('dark');
  const [osrmRouteCoords, setOsrmRouteCoords] = useState([]);
  const [routeCenter, setRouteCenter] = useState(null);
  const [currentCoords, setCurrentCoords] = useState(null);
  const [motion, setMotion] = useState({});
  const lastSample = useRef(0);
  const [gpsAccuracy, setGpsAccuracy] = useState(null);
  const sendingLocationRef = useRef(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [connectionState, setConnectionState] = useState('connecting');
  const [telemetryError, setTelemetryError] = useState('');
  const [geoState, setGeoState] = useState(() =>
    typeof navigator !== 'undefined' && (!navigator.geolocation || !window.isSecureContext) ? 'unavailable' : 'unknown'
  );
  const [autoGeocodedSource, setAutoGeocodedSource] = useState(null);
  const [autoGeocodedDest, setAutoGeocodedDest] = useState(null);
  const socketRef = useRef(null);
  const lastLocationSentAtRef = useRef(0);
  const lastUpload = useRef(null);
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

  const explicitSourceCoords = useMemo(
    () =>
      extractCoordinates(routeState.sourceCoordinates) ||
      extractCoordinates(storedSession.sourceCoordinates),
    [routeState.sourceCoordinates, storedSession.sourceCoordinates]
  );
  const explicitDestinationCoords = useMemo(
    () =>
      extractCoordinates(routeState.destinationCoordinates) ||
      extractCoordinates(storedSession.destinationCoordinates),
    [routeState.destinationCoordinates, storedSession.destinationCoordinates]
  );
  const finalSourceCoords = explicitSourceCoords || autoGeocodedSource;
  const finalDestinationCoords = explicitDestinationCoords || autoGeocodedDest;

  const refreshLiveData = useCallback(async () => {
    try {
      const [participantsRes, locationsRes] = await Promise.all([
        getParticipants(tripId),
        getLiveLocations(tripId),
      ]);
      const activeIds = new Set((participantsRes.participants || []).map((member) => String(member.userId)));
      setParticipants(participantsRes.participants || []);
      setLiveLocations((previous) => mergeLocations([...previous, ...(locationsRes.locations || [])])
        .filter((entry) => activeIds.has(String(entry.userId))));
    } catch {
      // Keep the last snapshot; the next reconnect or poll retries.
    }
  }, [tripId]);

  useEffect(() => {
    let active = true;

    const bootstrap = async () => {
      setBootState('loading');
      setBootError('');

      try {
        const [status, participantsRes, locationsRes] = await Promise.all([
          getTripStatus(tripId),
          getParticipants(tripId),
          getLiveLocations(tripId),
        ]);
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
        setParticipants(participantsRes.participants || []);
        setLiveLocations(mergeLocations(locationsRes.locations));
        saveTripSession({ tripId, ...meta });

        if (meta.status !== 'active') {
          setEnded(true);
          setBootState('ready');
          return;
        }

        if (meta.tripMode === 'group' && !meta.hasStarted) {
          navigate(`/trip/${tripId}/lobby`, { replace: true });
          return;
        }

        setBootState('ready');
      } catch (statusError) {
        if (!active) return;
        setBootError(
          statusError.message === 'Forbidden'
            ? 'You are not a participant in this trip.'
            : statusError.message
        );
        setBootState('error');
      }
    };

    bootstrap();

    return () => {
      active = false;
    };
  }, [tripId, navigate, reloadToken]);

  useEffect(() => {
    if (bootState !== 'ready' || ended) return;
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
  }, [bootState, ended, tripId, currentUserId, username, isHost, tripMeta]);

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (bootState !== 'ready') return undefined;

    let mounted = true;

    const autoGeocode = async () => {
      if (!explicitSourceCoords && tripMeta.source && !autoGeocodedSource) {
        try {
          const results = await searchLocations(tripMeta.source);
          if (mounted && results?.length) {
            const coords = extractCoordinates({ lat: results[0].lat, lon: results[0].lon });
            if (coords) setAutoGeocodedSource(coords);
          }
        } catch {
          // The route can still render from the stored location name.
        }
      }

      if (!explicitDestinationCoords && tripMeta.destination && !autoGeocodedDest) {
        try {
          const results = await searchLocations(tripMeta.destination);
          if (mounted && results?.length) {
            const coords = extractCoordinates({ lat: results[0].lat, lon: results[0].lon });
            if (coords) setAutoGeocodedDest(coords);
          }
        } catch {
          // The route can still render from the stored location name.
        }
      }
    };

    autoGeocode();

    return () => {
      mounted = false;
    };
  }, [
    bootState,
    tripMeta.source,
    tripMeta.destination,
    explicitSourceCoords,
    explicitDestinationCoords,
    autoGeocodedSource,
    autoGeocodedDest,
  ]);

  useEffect(() => {
    if (bootState !== 'ready') return undefined;

    let mounted = true;

    const fetchOsrmRoute = async () => {
      const hasCoords = Array.isArray(finalSourceCoords) && Array.isArray(finalDestinationCoords);

      if (!hasCoords && (!tripMeta.source || !tripMeta.destination)) {
        setOsrmRouteCoords([]);
        return;
      }

      try {
        const routeData = hasCoords
          ? await getRouteByCoords(
              finalSourceCoords[0],
              finalSourceCoords[1],
              finalDestinationCoords[0],
              finalDestinationCoords[1]
            )
          : await getRoute(tripMeta.source, tripMeta.destination);
        const geometryCoords = routeData?.geometry?.coordinates;

        if (!mounted) return;

        if (Array.isArray(geometryCoords) && geometryCoords.length >= 2) {
          const latLngCoords = geometryCoords
            .filter((coord) => Array.isArray(coord) && coord.length >= 2)
            .map(([lng, lat]) => [Number(lat), Number(lng)])
            .filter(([lat, lng]) => validateCoordinates(lat, lng));

          setOsrmRouteCoords(latLngCoords.length >= 2 ? latLngCoords : []);
          if (latLngCoords.length >= 2) {
            const mid = latLngCoords[Math.floor(latLngCoords.length / 2)];
            setRouteCenter(mid);
          }
          return;
        }

        setOsrmRouteCoords([]);
      } catch {
        if (mounted) setOsrmRouteCoords([]);
      }
    };

    fetchOsrmRoute();

    return () => {
      mounted = false;
    };
  }, [bootState, tripMeta.source, tripMeta.destination, finalSourceCoords, finalDestinationCoords]);

  useEffect(() => {
    if (bootState !== 'ready' || ended || connectionState === 'blocked') return undefined;
    let active = true;
    let timer;
    let running = false;
    const poll = async () => {
      if (!active || running) return;
      running = true;
      try { if (!document.hidden) await refreshLiveData(); }
      finally { running = false; }
      if (active) timer = setTimeout(poll, 10000);
    };
    const resume = () => {
      if (!document.hidden) { clearTimeout(timer); void poll(); }
    };
    timer = setTimeout(poll, 10000);
    document.addEventListener('visibilitychange', resume);
    return () => { active = false; clearTimeout(timer); document.removeEventListener('visibilitychange', resume); };
  }, [bootState, ended, connectionState, refreshLiveData]);

  useEffect(() => {
    if (bootState !== 'ready' || ended) return undefined;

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
      } catch {
        // Retry on the next tick.
      }
    }, 10000);

    return () => clearInterval(timer);
  }, [bootState, ended, tripId]);

  useEffect(() => {
    if (bootState !== 'ready' || ended) return undefined;

    const socket = createSocket(true);
    socketRef.current = socket;

    const unbindConnection = bindTripConnection(socket, {
      tripId, onReady: refreshLiveData, onState: setConnectionState, onError: setTelemetryError,
    });
    const handleParticipants = (payload) => {
      if (!payload?.participants) return;
      const activeIds = new Set(payload.participants.map((member) => String(member.userId)));
      setParticipants(payload.participants);
      setLiveLocations((previous) => previous.filter((entry) => activeIds.has(String(entry.userId))));
    };
    const handleTripEnded = () => {
      setEnded(true);
    };
    const handleLocation = (payload) => {
      if (!payload?.userId) return;
      const coords = normalizeLocation(payload);
      if (!coords) return;

      const incoming = {
        ...payload,
        location: { lat: coords[0], lng: coords[1] },
        online: true,
        lastLocationUpdate: payload.timestamp || new Date().toISOString(),
      };

      setLiveLocations((previous) => mergeLocations([...previous, incoming]));
    };

    const handleMotion = (sample) => {
      if (!sample?.userId || !normalizeLocation(sample) || !Number.isFinite(sample.observedAt)) return;
      setMotion(previous => previous[sample.userId]?.observedAt >= sample.observedAt
        ? previous : { ...previous, [sample.userId]: sample });
    };
    socket.on('motion-sample', handleMotion);
    socket.on('participants-updated', handleParticipants);
    socket.on('trip-ended', handleTripEnded);
    socket.on('receive-location', handleLocation);

    return () => {
      unbindConnection();
      socket.off('motion-sample', handleMotion);
      socket.off('participants-updated', handleParticipants);
      socket.off('trip-ended', handleTripEnded);
      socket.off('receive-location', handleLocation);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [bootState, ended, tripId, refreshLiveData]);

  const publishLocation = useCallback(
    async (position) => {
      if (!currentUserId || ended || connectionState === 'blocked' || sendingLocationRef.current) return;

      const now = Date.now();
      const observedAt = Math.trunc(position.timestamp);
      if (lastUpload.current?.tripId === tripId && observedAt <= lastUpload.current.observedAt) return;
      if (now - lastLocationSentAtRef.current < SEND_INTERVAL_MS) return;
      lastUpload.current = { tripId, observedAt };
      lastLocationSentAtRef.current = now;
      sendingLocationRef.current = true;

      const payload = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        speed: Math.max(0, Number.isFinite(position.coords.speed) ? position.coords.speed * 3.6 : 0),
        heading: Number.isFinite(position.coords.heading) ? position.coords.heading : 0,
        observedAt: Math.trunc(position.timestamp),
      };

      try {
        const socket = socketRef.current;
        if (socket?.connected && socket.convoyJoined && socket.io?.engine?.transport?.name !== 'polling') {
          const result = await socket.timeout(16000).emitWithAck('send-location', { tripId, ...payload });
          if (!result?.ok) throw new Error(result?.error || 'Location was not confirmed');
        } else {
          await updateLocation(tripId, payload);
        }
        if (!socketRef.current?.convoyBlocked) setTelemetryError('');
      } catch {
        if (!socketRef.current?.convoyBlocked) setTelemetryError('Your latest location was not confirmed. Sharing will retry with the next GPS update.');
      } finally {
        sendingLocationRef.current = false;
      }
    },
    [currentUserId, ended, tripId, connectionState]
  );

  useEffect(() => {
    if (ended || bootState !== 'ready' || !currentUserId) return undefined;
    if (!navigator.geolocation || !window.isSecureContext) return undefined;

    let active = true;
    let sampling = false;
    let pending;
    let retry;
    let newest = 0;
    const flush = () => {
      clearTimeout(retry);
      if (!active || !pending || connectionState === 'blocked') return;
      const remaining = SEND_INTERVAL_MS - (Date.now() - lastLocationSentAtRef.current);
      if (remaining > 0 || sendingLocationRef.current) {
        retry = setTimeout(flush, Math.max(30, remaining));
        return;
      }
      const position = pending;
      pending = null;
      if (Date.now() - position.timestamp <= 10000) void publishLocation(position);
    };
    const accept = (position) => {
      if (!active) return;
      const coords = normalizeLocation({ lat: position.coords.latitude, lng: position.coords.longitude });
      if (!coords || !Number.isFinite(position.timestamp) || Date.now() - position.timestamp > 10000 || position.timestamp > Date.now() + 5000) {
        setGeoState('unavailable');
        return;
      }
      if (position.timestamp <= newest) return;
      newest = position.timestamp;
      setGpsAccuracy(Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null);
      setCurrentCoords(coords);
      if (centeredTrip.current !== tripId) {
        centeredTrip.current = tripId;
        setFlyTarget({ lat: coords[0], lng: coords[1] });
      }
      setGeoState('ok');
      const socket = socketRef.current;
      if (socket?.connected && socket.convoyJoined && Date.now() - lastSample.current >= 460) {
        lastSample.current = Date.now();
        socket.volatile.emit('motion-sample', {
          tripId, lat: coords[0], lng: coords[1], speed: 0, heading: 0,
          observedAt: Math.trunc(position.timestamp),
        });
      }
      pending = position;
      flush();
    };
    const failure = (geoError) => {
      if (active) {
        pending = null;
        setGeoState(geoError.code === 1 ? 'denied' : 'unavailable');
      }
    };
    const options = { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 };
    const watchId = navigator.geolocation.watchPosition(accept, failure, options);
    // Request a fresh fix even when stationary. Do not re-stamp cached coordinates.
    const sample = () => {
      if (!active || sampling || document.hidden) return;
      sampling = true;
      navigator.geolocation.getCurrentPosition(
        (position) => { sampling = false; accept(position); },
        (error) => { sampling = false; failure(error); }, options
      );
    };
    const timer = setInterval(sample, 10000);
    document.addEventListener('visibilitychange', sample);
    return () => {
      active = false;
      clearInterval(timer);
      clearTimeout(retry);
      document.removeEventListener('visibilitychange', sample);
      navigator.geolocation.clearWatch(watchId);
    };
  }, [ended, bootState, currentUserId, publishLocation, connectionState, tripId]);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    []
  );

  const members = useMemo(() => {
    const memberById = new Map();

    participants.forEach((participant) => {
      const id = String(participant.userId);
      memberById.set(id, {
        userId: id,
        username: participant.username,
        vehicle: participant.vehicle || null,
        isHost: Boolean(participant.isHost),
        speed: 0,
        coords: null,
        color: null,
        isYou: currentUserId && String(currentUserId) === id,
        isOnline: false,
        lastLocationUpdate: null,
      });
    });

    liveLocations.forEach((locationData) => {
      const id = String(locationData.userId);
      const base = memberById.get(id) || {
        userId: id,
        username: locationData.username || `Member ${memberById.size + 1}`,
        vehicle: locationData.vehicle || null,
        isHost: Boolean(locationData.isHost),
        isYou: currentUserId && String(currentUserId) === id,
      };

      const sample = motion[id];
      const useSample = sample && sample.membershipEpoch === locationData.membershipEpoch &&
        sample.observedAt > (Date.parse(locationData.observedAt) || 0);
      const coords = normalizeLocation(useSample ? sample : locationData);
      memberById.set(id, {
        ...base,
        vehicle: base.vehicle || locationData.vehicle || null,
        speed: locationData.speed ?? base.speed ?? 0,
        coords,
        color: base.color,
        isOnline: isLocationFresh(useSample ? sample : locationData, nowMs),
        observedAt: base.isYou ? undefined : useSample ? sample.observedAt : Date.parse(locationData.observedAt),
        lastLocationUpdate: locationData.lastLocationUpdate || null,
      });
    });

    // The local map can follow the device immediately while peers await confirmation.
    const self = memberById.get(String(currentUserId));
    if (self && currentCoords && geoState === 'ok') self.coords = currentCoords;
    const entries = Array.from(memberById.values());

    return entries.map((member, index) => ({
      ...member,
      color: member.color || MEMBER_COLORS[index % MEMBER_COLORS.length],
    }));
  }, [participants, liveLocations, currentUserId, nowMs, currentCoords, geoState, motion]);

  const me = useMemo(() => members.find((member) => member.isYou) || null, [members]);

  const mapCenter = useMemo(() => {
    if (currentCoords) return currentCoords;
    if (me?.coords) return me.coords;
    if (routeCenter) return routeCenter;
    if (finalSourceCoords && finalDestinationCoords) {
      return [
        (finalSourceCoords[0] + finalDestinationCoords[0]) / 2,
        (finalSourceCoords[1] + finalDestinationCoords[1]) / 2,
      ];
    }
    if (finalSourceCoords) return finalSourceCoords;
    if (finalDestinationCoords) return finalDestinationCoords;
    const firstKnown = members.find((member) => member.coords)?.coords;
    if (firstKnown) return firstKnown;
    return DEFAULT_CENTER;
  }, [me, members, finalSourceCoords, finalDestinationCoords, routeCenter, currentCoords]);

  const routeCoords = useMemo(() => {
    if (osrmRouteCoords.length >= 2) {
      return osrmRouteCoords;
    }

    if (finalSourceCoords && finalDestinationCoords) {
      return [finalSourceCoords, finalDestinationCoords];
    }

    const coords = members.map((member) => member.coords).filter(Boolean);
    return coords.length >= 2 ? coords : [];
  }, [members, finalSourceCoords, finalDestinationCoords, osrmRouteCoords]);

  const topSourceMarker = routeCoords[0] || null;
  const topDestinationMarker = routeCoords[routeCoords.length - 1] || null;

  const actualSourceMarker = finalSourceCoords || topSourceMarker;
  const actualDestinationMarker = finalDestinationCoords || topDestinationMarker;

  const membersWithCoords = useMemo(
    () => members.filter((member) => Array.isArray(member.coords) && member.coords.length === 2),
    [members]
  );

  const isSoloTrip = tripMeta.tripMode === 'solo';
  const showTripCode = !isSoloTrip && Boolean(tripMeta.tripCode);
  const memberCount = isSoloTrip ? Math.max(members.length, 1) : members.length;
  const sourceLabel = tripMeta.source || 'Starting Point';
  const destinationLabel = tripMeta.destination || 'Destination';

  const handleCopy = async () => {
    if (!tripMeta.tripCode) return;

    try {
      await navigator.clipboard.writeText(tripMeta.tripCode);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('Could not copy the trip code.');
    }
  };

  const handleShare = async () => {
    if (!tripMeta.tripCode) return;

    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Convoy Trip',
          text: `Join my trip with code ${tripMeta.tripCode}`,
        });
        return;
      } catch {
        // Ignore cancelled share requests and fall back to copy.
      }
    }

    await handleCopy();
  };

  const handleEndTrip = async () => {
    if (!isHost) {
      setError('Only the host can end the trip.');
      return;
    }

    try {
      await endTrip(tripId);
      setEnded(true);
    } catch (endError) {
      setError(endError.message);
    }
  };

  const centerOnMe = () => {
    if (currentCoords) {
      setFlyTarget({ lat: currentCoords[0], lng: currentCoords[1] });
      return;
    }

    if (me?.coords) {
      setFlyTarget({ lat: me.coords[0], lng: me.coords[1] });
    }
  };

  if (bootState === 'loading') {
    return (
      <main className="trip-page">
        <div className="trip-page__state" role="status" aria-live="polite">
          <div className="trip-page__state-card">
            <h1>Loading trip…</h1>
            <p>Restoring the route, members, and live positions.</p>
          </div>
        </div>
      </main>
    );
  }

  if (bootState === 'error') {
    return (
      <main className="trip-page">
        <div className="trip-page__state" role="alert">
          <div className="trip-page__state-card">
            <h1>Unable to load this trip</h1>
            <p>{bootError || 'Check your connection and try again.'}</p>
            <div className="trip-page__state-actions">
              <button
                type="button"
                className="trip-page__state-button"
                onClick={() => setReloadToken((current) => current + 1)}
              >
                Retry
              </button>
              <button
                type="button"
                className="trip-page__state-button trip-page__state-button--ghost"
                onClick={() => navigate('/')}
              >
                Back to home
              </button>
            </div>
          </div>
        </div>
      </main>
    );
  }

  const showConnectionBanner = connectionState === 'reconnecting' || connectionState === 'connecting';
  const showGeolocationBanner = geoState !== 'ok';
  const showAccuracyBanner = geoState === 'ok' && gpsAccuracy > 100;

  return (
    <main className="trip-page">
      <MapContainer
        center={mapCenter}
        zoom={15}
        zoomControl={false}
        className="trip-page__map"
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {routeCoords.length >= 2 ? (
          <Polyline
            positions={routeCoords}
            pathOptions={{ color: '#0ea5e9', weight: 4, opacity: 0.8, dashArray: '8 6' }}
          />
        ) : null}
        {actualSourceMarker ? (
          <Marker position={actualSourceMarker} icon={createPinIcon('#22c55e', 'From')}>
            <Popup className="trip-page__location-popup">
              <div style={{ fontSize: '12px', fontWeight: 600 }}>Starting Point</div>
              <div style={{ fontSize: '11px', color: '#666', marginTop: '2px' }}>{sourceLabel}</div>
              <div style={{ fontSize: '10px', color: '#999', marginTop: '4px' }}>
                {actualSourceMarker[0].toFixed(4)}, {actualSourceMarker[1].toFixed(4)}
              </div>
            </Popup>
          </Marker>
        ) : null}
        {actualDestinationMarker ? (
          <Marker position={actualDestinationMarker} icon={createPinIcon('#ef4444', 'To')}>
            <Popup className="trip-page__location-popup">
              <div style={{ fontSize: '12px', fontWeight: 600 }}>Destination</div>
              <div style={{ fontSize: '11px', color: '#666', marginTop: '2px' }}>{destinationLabel}</div>
              <div style={{ fontSize: '10px', color: '#999', marginTop: '4px' }}>
                {actualDestinationMarker[0].toFixed(4)}, {actualDestinationMarker[1].toFixed(4)}
              </div>
            </Popup>
          </Marker>
        ) : null}

        {membersWithCoords.map((member) => <VehicleMarker key={member.userId} member={member} />)}

        {flyTarget ? <FlyToTarget lat={flyTarget.lat} lng={flyTarget.lng} /> : null}
      </MapContainer>

      <div className="trip-page__topbar animate-fade-in">
        <div className="trip-page__topbar-row">
          <button
            type="button"
            className="trip-page__back"
            onClick={() => navigate('/')}
            aria-label="Back to home"
          >
            <ArrowLeft size={18} />
          </button>

          <div className="trip-page__trip-card">
            <div className="trip-page__trip-main">
              <div className="trip-page__route-display">
                <span className="trip-page__location-name trip-page__location-name--source">{sourceLabel}</span>
                <span className="trip-page__route-arrow">→</span>
                <span className="trip-page__location-name trip-page__location-name--destination">{destinationLabel}</span>
              </div>

              {showTripCode ? (
                <div className="trip-page__trip-code-row">
                  <span className="trip-page__trip-code">{tripMeta.tripCode}</span>
                  <button
                    type="button"
                    className="trip-page__icon-button"
                    onClick={handleCopy}
                    title="Copy trip code"
                    aria-label={copied ? 'Trip code copied' : 'Copy trip code'}
                  >
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                </div>
              ) : null}
            </div>

            <div className="trip-page__count-badge" role="status" aria-label={`${memberCount} participants`}>
              <Users size={13} aria-hidden="true" />
              <span>{memberCount}</span>
            </div>
          </div>

          <button
            type="button"
            className="trip-page__theme-toggle"
            onClick={() => setMapTheme(mapTheme === 'dark' ? 'light' : 'dark')}
            title={`Switch to ${mapTheme === 'dark' ? 'light' : 'dark'} theme`}
            aria-label={`Switch to ${mapTheme === 'dark' ? 'light' : 'dark'} map theme`}
          >
            {mapTheme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
          </button>
        </div>

        {showConnectionBanner || showGeolocationBanner || showAccuracyBanner || telemetryError ? (
          <div className="trip-page__banners">
            {telemetryError ? (
              <p className="trip-page__banner trip-page__banner--warning" role="alert">
                <WifiOff size={14} aria-hidden="true" />
                <span>{telemetryError}</span>
              </p>
            ) : null}
            {showConnectionBanner ? (
              <p className="trip-page__banner trip-page__banner--warning" role="status" aria-live="polite">
                <WifiOff size={14} aria-hidden="true" />
                <span>Connecting to live updates… Locations may be delayed.</span>
              </p>
            ) : null}
            {showAccuracyBanner ? (
              <p className="trip-page__banner trip-page__banner--warning" role="status">
                <MapPinOff size={14} aria-hidden="true" />
                <span>GPS accuracy is about {Math.round(gpsAccuracy)} m. Your position may be imprecise.</span>
              </p>
            ) : null}
            {showGeolocationBanner ? (
              <p className="trip-page__banner trip-page__banner--warning" role="status" aria-live="polite">
                <MapPinOff size={14} aria-hidden="true" />
                <span>
                  {geoState === 'unknown' ? 'Waiting for your GPS location…' : geoState === 'denied'
                    ? 'Location access is blocked, so your convoy can’t see you. Allow location for this site in your browser settings, then reload.'
                    : 'Location isn’t available on this device, so your convoy can’t see you on the map.'}
                </span>
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className={`trip-page__sheet-wrap ${sheetOpen ? 'trip-page__sheet-wrap--open' : ''}`}>
        <div className="trip-page__fab-row">
          {showTripCode ? (
            <div className="trip-page__fab-item">
              <FloatingButton icon={<Share2 size={18} />} label="Share trip" onClick={handleShare} />
              <span className="trip-page__fab-label">Share</span>
            </div>
          ) : null}
          <div className="trip-page__fab-item">
            <FloatingButton icon={<Crosshair size={18} />} label="Center on my location" onClick={centerOnMe} />
            <span className="trip-page__fab-label">Center</span>
          </div>
          {isHost ? (
            <div className="trip-page__fab-item">
              <FloatingButton icon={<Power size={18} />} label="End trip" onClick={handleEndTrip} variant="destructive" />
              <span className="trip-page__fab-label">End</span>
            </div>
          ) : null}
        </div>

        <div className="trip-page__sheet">
          <button
            type="button"
            className="trip-page__sheet-toggle"
            onClick={() => setSheetOpen((current) => !current)}
            aria-expanded={sheetOpen}
          >
            <div className="trip-page__sheet-handle" />
            <div className="trip-page__sheet-label">
              {sheetOpen ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
              <span>{sheetOpen ? 'Hide' : 'Show'} Members</span>
            </div>
          </button>

          <div className="trip-page__sheet-body">
            {error ? <p className="error trip-page__error" role="alert">{error}</p> : null}

            <div className="trip-page__members">
              {members.map((member, index) => {
                const distance = me?.coords && member.coords ? haversineKm(me.coords, member.coords) : null;
                const distanceLabel = !member.coords ? 'Waiting for GPS' : !member.isOnline ? 'Last known' : member.isYou ? 'You' : distance === null ? 'Location available' : `${distance} km`;
                const canCenterMember = Array.isArray(member.coords) && member.coords.length === 2;

                return (
                  <button
                    key={member.userId}
                    type="button"
                    className="trip-page__member animate-fade-in"
                    style={{ animationDelay: `${index * 0.05}s`, animationFillMode: 'both' }}
                    onClick={() => {
                      if (!canCenterMember) return;
                      setFlyTarget({ lat: member.coords[0], lng: member.coords[1] });
                    }}
                  >
                    <div className="trip-page__avatar" style={{ backgroundColor: member.color }}>
                      {(member.username || 'Member').charAt(0).toUpperCase()}
                    </div>

                    <div className="trip-page__member-info">
                      <p className="trip-page__member-name">
                        {member.username}
                        {member.isYou ? <span className="trip-page__you-tag">(You)</span> : null}
                      </p>
                      <p className="trip-page__member-meta">
                        {getVehicleIcon(member.vehicle?.type)}
                        <span>
                          {member.vehicle?.vehicleName || 'Vehicle'}
                          {' '}
                          •
                          {' '}
                          {member.vehicle?.type || (member.isHost ? 'host' : 'member')}
                        </span>
                      </p>
                    </div>

                    <div className="trip-page__member-distance">
                      <p className="trip-page__member-distance-value">{distanceLabel}</p>
                      <p className="trip-page__member-distance-subtext">
                        {!member.coords ? 'No location yet' : !member.isOnline ? 'Location is stale' : member.isYou ? `${member.speed ?? 0} km/h` : 'away'}
                      </p>
                    </div>

                    <div className="trip-page__live-indicator">
                      {member.isOnline ? <div className="trip-page__live-indicator-ping" style={{ backgroundColor: member.color }} /> : null}
                      <div className="trip-page__live-indicator-dot" style={{ backgroundColor: member.isOnline ? member.color : '#9ca3af' }} />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {ended ? (
        <div className="trip-page__ended" role="alert">
          <div className="trip-page__ended-card">
            <Power size={22} aria-hidden="true" />
            <h2>This trip has ended</h2>
            <p>The host ended this trip. Live locations have stopped updating.</p>
            <button
              type="button"
              className="trip-page__ended-button"
              onClick={() => navigate('/', { replace: true })}
            >
              Back to home
            </button>
          </div>
        </div>
      ) : null}
    </main>
  );
}

export default TripLivePage;
