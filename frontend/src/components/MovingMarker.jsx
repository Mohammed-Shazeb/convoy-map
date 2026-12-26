import { useEffect, useRef, useState } from 'react';
import { Marker } from 'react-leaflet';
import { interpolatePosition } from '../utils/liveTracking.js';

export default function MovingMarker({ position, fresh, local, icon, children }) {
  const markerRef = useRef(null);
  const previousArrival = useRef(0);
  const cadence = useRef(local ? 500 : 1450);
  const [initialPosition] = useState(position);
  const [lat, lng] = position;
  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) return undefined;
    const target = [lat, lng];
    const current = marker.getLatLng();
    const from = [current.lat, current.lng];
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const start = performance.now();
    const gap = start - previousArrival.current;
    if (previousArrival.current && gap > 50 && gap < 4500) {
      cadence.current = cadence.current * 0.6 + gap * 0.4;
    }
    previousArrival.current = start;
    // Interpolate only between confirmed fixes. Never predict beyond the last fix.
    if (!fresh || reduced.matches || document.hidden || current.distanceTo(target) > 1000) {
      marker.setLatLng(target);
      return undefined;
    }
    let frame;
    const duration = local ? Math.min(950, cadence.current * 1.08)
      : Math.max(1500, Math.min(2800, cadence.current * 1.45));
    const tick = (now) => {
      const t = Math.min(1, Math.max(0, (now - start) / duration));
      // Move promptly, then ease through the last part if a packet arrives late.
      const progress = local ? t : t * (1.55 - 0.55 * t);
      marker.setLatLng(interpolatePosition(from, target, progress));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    const finish = () => { cancelAnimationFrame(frame); marker.setLatLng(target); };
    const visibility = () => { if (document.hidden) finish(); };
    frame = requestAnimationFrame(tick);
    reduced.addEventListener('change', finish);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      cancelAnimationFrame(frame);
      reduced.removeEventListener('change', finish);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [lat, lng, fresh, local]);
  return <Marker ref={markerRef} position={initialPosition} icon={icon}>{children}</Marker>;
}
