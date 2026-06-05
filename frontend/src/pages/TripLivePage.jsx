import { useEffect, useMemo, useState, useRef } from 'react';
import {
  ArrowLeft,
  Bike,
  Car,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Crosshair,
  Moon,
  Power,
  Share2,
  Sun,
  Truck,
  Users,
} from 'lucide-react';
import { MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from 'react-leaflet';
import L from 'leaflet';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { endTrip, getLiveLocations, getParticipants, getRoute, getRouteByCoords, searchLocations, updateLocation } from '../services/api.js';
import { createSocket } from '../services/socket.js';
import 'leaflet/dist/leaflet.css';
import './TripLivePage.css';

const DEFAULT_CENTER = [19.076, 72.8777];
const MEMBER_COLORS = ['#0ea5e9', '#22c55e', '#f59e0b', '#a855f7', '#ef4444', '#14b8a6'];

function normalizeLocation(entry) {
  if (!entry) return null;

  const lat = entry.location?.lat ?? entry.lat ?? entry.latitude ?? null;
  const lng = entry.location?.lng ?? entry.lng ?? entry.longitude ?? null;

  if (lat === null || lng === null || Number.isNaN(Number(lat)) || Number.isNaN(Number(lng))) {
    return null;
  }

  return [Number(lat), Number(lng)];
}

function createVehicleIcon(color, label) {
  return L.divIcon({
    className: 'convoy-marker',
    html: `
      <div style="display:flex;flex-direction:column;align-items:center;pointer-events:auto;">
        <span style="background:hsl(210 30% 12%);color:#fff;font-size:10px;font-weight:700;padding:2px 8px;border-radius:6px;white-space:nowrap;margin-bottom:4px;font-family:'Plus Jakarta Sans',sans-serif;">${label}</span>
        <div style="width:32px;height:32px;border-radius:50%;background:${color};border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;">
          <div style="width:10px;height:10px;border-radius:50%;background:#fff;"></div>
        </div>
      </div>
    `,
    iconSize: [60, 50],
    iconAnchor: [30, 50],
  });
}

function createPinIcon(color, label = '') {
  const labelHtml = label ? `<span style="background:hsl(210 30% 12%);color:#fff;font-size:9px;font-weight:700;padding:1px 6px;border-radius:4px;white-space:nowrap;margin-bottom:3px;font-family:'Plus Jakarta Sans',sans-serif;display:block;">${label}</span>` : '';
  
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
    map.flyTo([lat, lng], 11, { duration: 1 });
  }, [lat, lng, map]);

  return null;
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
  const state = location.state || {};

  const [participants, setParticipants] = useState([]);
  const [liveLocations, setLiveLocations] = useState([]);
  const [error, setError] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [flyTarget, setFlyTarget] = useState(null);
  const [mapTheme, setMapTheme] = useState('dark'); // 'dark' or 'light'
  const [osrmRouteCoords, setOsrmRouteCoords] = useState([]);
  const [routeCenter, setRouteCenter] = useState(null);
  const [currentCoords, setCurrentCoords] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const socketRef = useRef(null);
  const lastLocationSentAtRef = useRef(0);

  const tripCode = state.tripCode || null;
  const destination = state.destination || 'Destination';
  const source = state.source || 'Starting Point';
  const tripMode = state.tripMode || 'solo';
  // Determine host status from navigation state OR participants returned by server
  const isHost = useMemo(() => {
    if (state.isHost) return true;
    if (!state.userId || !participants) return false;
    return participants.some((p) => String(p.userId) === String(state.userId) && p.isHost === true);
  }, [state.isHost, state.userId, participants]);

  // Validate and normalize trip coordinates with multiple fallback checks
  const validateCoordinates = (lat, lng) => {
    const latNum = Number(lat);
    const lngNum = Number(lng);
    return (
      !Number.isNaN(latNum) &&
      !Number.isNaN(lngNum) &&
      latNum >= -90 &&
      latNum <= 90 &&
      lngNum >= -180 &&
      lngNum <= 180
    );
  };

  // Helper to extract coordinates from various formats
  const extractCoordinates = (coordObj) => {
    if (!coordObj) return null;
    
    // Try multiple property name combinations
    let lat = coordObj.lat ?? coordObj.latitude ?? coordObj.Lat ?? coordObj.Latitude;
    let lng = coordObj.lon ?? coordObj.lng ?? coordObj.longitude ?? coordObj.Lng ?? coordObj.Long ?? coordObj.Longitude;
    
    // If direct properties don't exist, try nested structures
    if ((lat === undefined || lng === undefined) && coordObj.location) {
      lat = lat ?? coordObj.location.lat ?? coordObj.location.latitude;
      lng = lng ?? coordObj.location.lon ?? coordObj.location.lng ?? coordObj.location.longitude;
    }
    
    // Try coordinates property (sometimes used)
    if ((lat === undefined || lng === undefined) && coordObj.coordinates) {
      if (Array.isArray(coordObj.coordinates) && coordObj.coordinates.length >= 2) {
        lng = coordObj.coordinates[0];
        lat = coordObj.coordinates[1];
      }
    }
    
    if (lat !== undefined && lng !== undefined) {
      const latNum = Number(lat);
      const lngNum = Number(lng);
      if (!Number.isNaN(latNum) && !Number.isNaN(lngNum) && 
          latNum >= -90 && latNum <= 90 && 
          lngNum >= -180 && lngNum <= 180) {
        return [latNum, lngNum];
      }
    }
    return null;
  };

  const sourceCoords = useMemo(() => {
    const extracted = extractCoordinates(state.sourceCoordinates);
    return extracted;
  }, [state.sourceCoordinates]);

  const destinationCoords = useMemo(() => {
    const extracted = extractCoordinates(state.destinationCoordinates);
    return extracted;
  }, [state.destinationCoordinates]);

  useEffect(() => {
    if (!navigator.geolocation) return;

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const coords = [position.coords.latitude, position.coords.longitude];
        setCurrentCoords(coords);
        setFlyTarget({ lat: coords[0], lng: coords[1] });
      },
      () => {
        // Ignore: map falls back to route/source/member coordinates.
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 10000,
      }
    );
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 10000);

    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let mounted = true;

    const fetchData = async () => {
      try {
        const [participantsRes, locationsRes] = await Promise.all([
          getParticipants(tripId),
          getLiveLocations(tripId),
        ]);

        if (!mounted) return;
        setParticipants(participantsRes.participants || []);
        const uniqueLocations = Object.values(
          (locationsRes.locations || []).reduce((acc, entry) => {
            const key = String(entry.userId);
            acc[key] = { ...(acc[key] || {}), ...entry };
            return acc;
          }, {})
        );
        setLiveLocations(uniqueLocations);
      } catch (fetchError) {
        if (!mounted) return;
        setError(fetchError.message);
      }
    };

    fetchData();

    return () => {
      mounted = false;
    };
  }, [tripId]);

  useEffect(() => {
    let active = true;
    let timer;

    const refreshParticipants = async () => {
      try {
        const data = await getParticipants(tripId);
        if (active) setParticipants(data.participants || []);
      } catch {
        // ignore refresh errors
      }
    };

    refreshParticipants();
    timer = setInterval(refreshParticipants, 5000);

    return () => {
      active = false;
      if (timer) clearInterval(timer);
    };
  }, [tripId]);

  useEffect(() => {
    let active = true;
    let timer;

    const refreshStatus = async () => {
      try {
        const status = await getTripStatus(tripId);
        if (!active) return;
        if (status.status && status.status !== 'active') {
          setError('Trip has ended.');
          navigate('/', { replace: true });
        }
      } catch {
        // ignore status refresh errors
      }
    };

    refreshStatus();
    timer = setInterval(refreshStatus, 10000);

    return () => {
      active = false;
      if (timer) clearInterval(timer);
    };
  }, [tripId, navigate]);

  // Auto-geocode locations if coordinates are missing but location names are provided
  const [autoGeocodedSource, setAutoGeocodedSource] = useState(null);
  const [autoGeocodedDest, setAutoGeocodedDest] = useState(null);

  useEffect(() => {
    let isMounted = true;

    const autoGeocode = async () => {
      // Auto-geocode source if not provided but location name exists
      if (!sourceCoords && source && source !== 'Starting Point' && !autoGeocodedSource) {
        try {
          const results = await searchLocations(source);
          if (isMounted && results && results.length > 0) {
            const coords = extractCoordinates({ lat: results[0].lat, lon: results[0].lon });
            if (coords) {
              setAutoGeocodedSource(coords);
            }
          }
        } catch (err) {
          console.warn('Could not auto-geocode source location:', err);
        }
      }

      // Auto-geocode destination if not provided but location name exists
      if (!destinationCoords && destination && destination !== 'Destination' && !autoGeocodedDest) {
        try {
          const results = await searchLocations(destination);
          if (isMounted && results && results.length > 0) {
            const coords = extractCoordinates({ lat: results[0].lat, lon: results[0].lon });
            if (coords) {
              setAutoGeocodedDest(coords);
            }
          }
        } catch (err) {
          console.warn('Could not auto-geocode destination location:', err);
        }
      }
    };

    autoGeocode();

    return () => {
      isMounted = false;
    };
  }, [source, destination, sourceCoords, destinationCoords, autoGeocodedSource, autoGeocodedDest]);

  // Use auto-geocoded coordinates if explicit coordinates are not available
  const finalSourceCoords = sourceCoords || autoGeocodedSource;
  const finalDestinationCoords = destinationCoords || autoGeocodedDest;

  useEffect(() => {
    let mounted = true;

    const fetchOsrmRoute = async () => {
      const fromQuery = (source || '').trim();
      const toQuery = (destination || '').trim();

      const hasCoords = Array.isArray(finalSourceCoords) && Array.isArray(finalDestinationCoords);

      if (!hasCoords && (!fromQuery || !toQuery || fromQuery === 'Starting Point' || toQuery === 'Destination')) {
        if (mounted) setOsrmRouteCoords([]);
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
          : await getRoute(fromQuery, toQuery);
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
  }, [source, destination, finalSourceCoords, finalDestinationCoords]);

  // Performance: Track last update time and pending updates for throttling
  const lastUpdateTimeRef = useRef(0);
  const pendingUpdatesRef = useRef(new Map());
  const updateBatchTimerRef = useRef(null);

  // Performance: Process batched updates every 5 seconds
  const processPendingUpdates = () => {
    if (pendingUpdatesRef.current.size === 0) return;

    setLiveLocations((prev) => {
      const updates = Array.from(pendingUpdatesRef.current.values());
      const cloned = [...prev];

      updates.forEach((payload) => {
        const index = cloned.findIndex((item) => String(item.userId) === String(payload.userId));
        if (index === -1) {
          cloned.push(payload);
        } else {
          cloned[index] = {
            ...cloned[index],
            ...payload,
          };
        }
      });

      pendingUpdatesRef.current.clear();
      return cloned;
    });
  };

  // Mark stale locations offline if no update in ~25s
  useEffect(() => {
    const timer = setInterval(() => {
      setLiveLocations((prev) => prev.map((entry) => {
        const last = entry.lastLocationUpdate ? new Date(entry.lastLocationUpdate) : null;
        const online = last ? Date.now() - last.getTime() <= 25000 : true;
        return { ...entry, online };
      }));
    }, 10000);

    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const socket = createSocket();
    socketRef.current = socket;
    socket.emit('join-trip-room', tripId);

    socket.on('participants-updated', (payload) => {
      if (!payload?.participants) return;
      setParticipants(payload.participants || []);
    });

    socket.on('trip-ended', (payload) => {
      if (!payload?.tripId) return;
      setError('Trip has ended.');
      navigate('/', { replace: true });
    });

    // Performance: Throttle updates to 5-second intervals, batch rapid updates
    socket.on('receive-location', (payload) => {
      const now = Date.now();
      pendingUpdatesRef.current.set(String(payload.userId), {
        ...payload,
        online: true,
        lastLocationUpdate: payload.timestamp || new Date().toISOString(),
      });

      // If enough time has passed, process updates immediately
      if (now - lastUpdateTimeRef.current >= 5000) {
        lastUpdateTimeRef.current = now;
        processPendingUpdates();
      } else if (!updateBatchTimerRef.current) {
        // Schedule batch update for next window
        updateBatchTimerRef.current = setTimeout(() => {
          lastUpdateTimeRef.current = Date.now();
          processPendingUpdates();
          updateBatchTimerRef.current = null;
        }, Math.max(0, 5000 - (now - lastUpdateTimeRef.current)));
      }
    });

    return () => {
      if (updateBatchTimerRef.current) {
        clearTimeout(updateBatchTimerRef.current);
      }
      socket.off('participants-updated');
      socket.off('trip-ended');
      socketRef.current = null;
      socket.disconnect();
    };
  }, [tripId]);

  useEffect(() => {
    if (!state.userId || !tripId || !navigator.geolocation) return;

    const publishLocation = async (position) => {
      const now = Date.now();
      if (now - lastLocationSentAtRef.current < 5000) return;

      lastLocationSentAtRef.current = now;

      const payload = {
        userId: state.userId,
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        speed: Number(position.coords.speed || 0),
        heading: Number(position.coords.heading || 0),
      };

      try {
        await updateLocation(tripId, payload);
      } catch {
        // Ignore transient write failures; next update retries.
      }

      if (socketRef.current) {
        socketRef.current.emit('send-location', {
          tripId,
          userId: state.userId,
          latitude: payload.lat,
          longitude: payload.lng,
          speed: payload.speed,
          heading: payload.heading,
        });
      }
    };

    const watchId = navigator.geolocation.watchPosition(
      publishLocation,
      () => {
        // If permission is denied, map still shows other users.
      },
      {
        enableHighAccuracy: true,
        maximumAge: 5000,
        timeout: 12000,
      }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [state.userId, tripId]);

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
        isYou: state.userId && String(state.userId) === id,
        isOnline: true,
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
        isYou: state.userId && String(state.userId) === id,
      };

      const coords = normalizeLocation(locationData);
      const lastUpdate = locationData.lastLocationUpdate ? new Date(locationData.lastLocationUpdate) : null;
      const onlineFromServer = typeof locationData.online === 'boolean' ? locationData.online : null;
      const onlineByTimestamp = lastUpdate ? nowMs - lastUpdate.getTime() <= 25000 : true;

      memberById.set(id, {
        ...base,
        vehicle: base.vehicle || locationData.vehicle || null,
        speed: locationData.speed ?? base.speed ?? 0,
        coords,
        color: base.color,
        isOnline: onlineFromServer ?? onlineByTimestamp,
        lastLocationUpdate: locationData.lastLocationUpdate || null,
      });
    });

    const entries = Array.from(memberById.values());

    return entries.map((member, index) => ({
      ...member,
      color: member.color || MEMBER_COLORS[index % MEMBER_COLORS.length],
    }));
  }, [participants, liveLocations, state.userId, nowMs]);

  const me = useMemo(() => members.find((member) => member.isYou) || members[0] || null, [members]);

  // Debug: log which coordinates are used for map center
  useEffect(() => {
    // eslint-disable-next-line no-console
    console.debug('Map center source:', { currentCoords, meCoords: me?.coords, routeCenter, finalSourceCoords, finalDestinationCoords });
  }, [currentCoords, me?.coords, routeCenter, finalSourceCoords, finalDestinationCoords]);

  const mapCenter = useMemo(() => {
    // Priority 1: Current user's location (highest priority)
    if (currentCoords) return currentCoords;
    // Priority 2: My location from other members
    if (me?.coords) return me.coords;
    // Priority 3: Center of route if available
    if (routeCenter) return routeCenter;
    // Priority 4: Center between source and destination
    if (finalSourceCoords && finalDestinationCoords) {
      return [
        (finalSourceCoords[0] + finalDestinationCoords[0]) / 2,
        (finalSourceCoords[1] + finalDestinationCoords[1]) / 2,
      ];
    }
    // Priority 5: Source or destination if one exists
    if (finalSourceCoords) return finalSourceCoords;
    if (finalDestinationCoords) return finalDestinationCoords;
    // Priority 6: First member's known location
    const firstKnown = members.find((member) => member.coords)?.coords;
    if (firstKnown) return firstKnown;
    // Fallback: Mumbai (should rarely reach here now)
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

  // Use actual trip coordinates if available (explicit or auto-geocoded)
  const actualSourceMarker = finalSourceCoords || topSourceMarker;
  const actualDestinationMarker = finalDestinationCoords || topDestinationMarker;

  const membersWithCoords = useMemo(
    () => members.filter((member) => Array.isArray(member.coords) && member.coords.length === 2),
    [members]
  );

  const markerMembers = useMemo(() => {
    const base = actualSourceMarker || mapCenter || DEFAULT_CENTER;

    return members.map((member, index) => {
      if (Array.isArray(member.coords) && member.coords.length === 2) {
        return {
          ...member,
          markerCoords: member.coords,
          isPlaceholder: false,
        };
      }

      const angle = (index / Math.max(1, members.length)) * Math.PI * 2;
      const radius = 0.0012;

      return {
        ...member,
        markerCoords: [
          base[0] + radius * Math.cos(angle),
          base[1] + radius * Math.sin(angle),
        ],
        isPlaceholder: true,
      };
    });
  }, [members, actualSourceMarker, mapCenter]);

  const isSoloTrip = tripMode === 'solo';
  const showCopyButton = !isSoloTrip && Boolean(tripCode);
  const memberCount = isSoloTrip ? Math.max(members.length, 1) : members.length;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(tripCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Convoy Trip',
          text: `Join my trip with code ${tripCode}`,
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
      await endTrip(tripId, { userId: state.userId });
      navigate('/', { replace: true });
    } catch (endError) {
      setError(endError.message);
    }
  };

  const centerOnMe = () => {
    // Prefer actual device location if available, otherwise use member coords
    if (currentCoords) {
      setFlyTarget({ lat: currentCoords[0], lng: currentCoords[1] });
      return;
    }

    if (me?.coords) {
      setFlyTarget({ lat: me.coords[0], lng: me.coords[1] });
    }
  };

  // Performance: Multi-user marker clustering - offset nearby markers to prevent overlap
  const getMarkerOffset = useMemo(() => {
    const clusterThreshold = 0.005; // ~500m at equator
    const clusters = [];
    const processedIndices = new Set();

    membersWithCoords.forEach((member, idx) => {
      if (processedIndices.has(idx)) return;

      const cluster = [member];
      processedIndices.add(idx);

      membersWithCoords.forEach((other, otherIdx) => {
        if (idx === otherIdx || processedIndices.has(otherIdx)) return;

        const latDiff = Math.abs(member.coords[0] - other.coords[0]);
        const lngDiff = Math.abs(member.coords[1] - other.coords[1]);

        if (latDiff < clusterThreshold && lngDiff < clusterThreshold) {
          cluster.push(other);
          processedIndices.add(otherIdx);
        }
      });

      clusters.push(cluster);
    });

    // Apply offset pattern for clustered markers
    const offsets = new Map();
    clusters.forEach((cluster) => {
      if (cluster.length === 1) {
        offsets.set(cluster[0].userId, [0, 0]);
      } else {
        const baseCoords = cluster[0].coords;
        const offsetDistance = 0.0008; // ~80m spacing between offset markers

        cluster.forEach((member, idx) => {
          const angle = (idx / cluster.length) * Math.PI * 2;
          const offsetLat = baseCoords[0] + offsetDistance * Math.cos(angle);
          const offsetLng = baseCoords[1] + offsetDistance * Math.sin(angle);
          offsets.set(member.userId, [offsetLat, offsetLng]);
        });
      }
    });

    return (memberId) => offsets.get(memberId) || [0, 0];
  }, [membersWithCoords]);

  return (
    <main className="trip-page">
      <MapContainer
        center={mapCenter}
        zoom={8}
        zoomControl={false}
        className="trip-page__map"
      >
        <TileLayer
          attribution='&copy; <a href="https://carto.com/">CARTO</a>'
          url={mapTheme === 'dark' 
            ? "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
            : "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png"
          }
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
            <div style={{ fontSize: '11px', color: '#666', marginTop: '2px' }}>{source}</div>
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
            <div style={{ fontSize: '11px', color: '#666', marginTop: '2px' }}>{destination}</div>
            <div style={{ fontSize: '10px', color: '#999', marginTop: '4px' }}>
              {actualDestinationMarker[0].toFixed(4)}, {actualDestinationMarker[1].toFixed(4)}
            </div>
          </Popup>
          </Marker>
        ) : null}

        {markerMembers.map((member) => {
          const hasLiveCoords = !member.isPlaceholder;
          const offset = hasLiveCoords ? getMarkerOffset(member.userId) : [0, 0];
          const displayCoords = [member.markerCoords[0] + offset[0], member.markerCoords[1] + offset[1]];
          const markerColor = member.isOnline ? member.color : '#9ca3af';
          return (
            <Marker
              key={member.userId}
              position={displayCoords}
              icon={createVehicleIcon(markerColor, member.username)}
            >
              <Popup>
                <span className="trip-page__popup-name">{member.username}</span>
                {' '}
                -
                {' '}
                {member.vehicle?.type || 'vehicle'}
                {member.isPlaceholder ? ' (waiting for live GPS)' : ''}
                {!member.isOnline ? ' • offline' : ''}
              </Popup>
            </Marker>
          );
        })}

        {flyTarget ? <FlyToTarget lat={flyTarget.lat} lng={flyTarget.lng} /> : null}
      </MapContainer>

      <div className="trip-page__topbar animate-fade-in">
        <div className="trip-page__topbar-row">
          <button
            type="button"
            className="trip-page__back"
            onClick={() => navigate('/')}
          >
            <ArrowLeft size={18} />
          </button>

          <div className="trip-page__trip-card">
            <div className="trip-page__trip-main">
              <div className="trip-page__route-display">
                <span className="trip-page__location-name trip-page__location-name--source">{source}</span>
                <span className="trip-page__route-arrow">→</span>
                <span className="trip-page__location-name trip-page__location-name--destination">{destination}</span>
              </div>

              {showCopyButton ? (
                <div className="trip-page__trip-code-row">
                  <span className="trip-page__trip-code">{tripCode}</span>
                  <button
                    type="button"
                    className="trip-page__icon-button"
                    onClick={handleCopy}
                    title="Copy trip code"
                  >
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                </div>
              ) : null}
            </div>

            <div className="trip-page__count-badge">
              <Users size={13} />
              <span>{memberCount}</span>
            </div>
          </div>

          <button
            type="button"
            className="trip-page__theme-toggle"
            onClick={() => setMapTheme(mapTheme === 'dark' ? 'light' : 'dark')}
            title={`Switch to ${mapTheme === 'dark' ? 'light' : 'dark'} theme`}
          >
            {mapTheme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
          </button>
        </div>
      </div>

      <div className={`trip-page__sheet-wrap ${sheetOpen ? 'trip-page__sheet-wrap--open' : ''}`}>
        <div className="trip-page__fab-row">
          <div className="trip-page__fab-item">
            <FloatingButton icon={<Share2 size={18} />} label="Share" onClick={handleShare} />
            <span className="trip-page__fab-label">Share</span>
          </div>
          <div className="trip-page__fab-item">
            <FloatingButton icon={<Crosshair size={18} />} label="Center" onClick={centerOnMe} />
            <span className="trip-page__fab-label">Center</span>
          </div>
          <div className="trip-page__fab-item">
            <FloatingButton icon={<Power size={18} />} label="End Trip" onClick={handleEndTrip} variant="destructive" />
            <span className="trip-page__fab-label">End</span>
          </div>
        </div>

        <div className="trip-page__sheet">
          <button
            type="button"
            className="trip-page__sheet-toggle"
            onClick={() => setSheetOpen((current) => !current)}
          >
            <div className="trip-page__sheet-handle" />
            <div className="trip-page__sheet-label">
              {sheetOpen ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
              <span>{sheetOpen ? 'Hide' : 'Show'} Members</span>
            </div>
          </button>

          <div className="trip-page__sheet-body">
            {error ? <p className="error trip-page__error">{error}</p> : null}

            <div className="trip-page__members">
              {members.map((member, index) => {
                const distance = me?.coords && member.coords ? haversineKm(me.coords, member.coords) : null;
                const distanceLabel = member.isYou ? 'You' : distance === null ? (member.isOnline ? 'Live' : 'Offline') : `${distance} km`;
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
                      {member.username.charAt(0).toUpperCase()}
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
                        {member.isYou ? `${member.speed ?? 0} km/h` : member.isOnline ? 'away' : 'stale'}
                      </p>
                    </div>

                    <div className="trip-page__live-indicator">
                      <div className="trip-page__live-indicator-ping" style={{ backgroundColor: member.color }} />
                      <div className="trip-page__live-indicator-dot" style={{ backgroundColor: member.color }} />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}

export default TripLivePage;
