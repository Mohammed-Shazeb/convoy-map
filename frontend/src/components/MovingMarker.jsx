import { useEffect, useRef, useState } from 'react';
import { Marker } from 'react-leaflet';
import { interpolatePosition } from '../utils/liveTracking.js';

export default function MovingMarker({ position, fresh, icon, children }) {
  const markerRef = useRef(null);
  const [initialPosition] = useState(position);
  const [lat, lng] = position;
  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) return undefined;
    const target = [lat, lng];
    const current = marker.getLatLng();
    const from = [current.lat, current.lng];
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    // Interpolate only between confirmed fixes. Never predict beyond the last fix.
    if (!fresh || reduced.matches || document.hidden || current.distanceTo(target) > 1000) {
      marker.setLatLng(target);
      return undefined;
    }
    let frame;
    const start = performance.now();
    const tick = (now) => {
      const progress = Math.min(1, (now - start) / 1900);
      marker.setLatLng(interpolatePosition(from, target, progress));
      if (progress < 1) frame = requestAnimationFrame(tick);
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
  }, [lat, lng, fresh]);
  return <Marker ref={markerRef} position={initialPosition} icon={icon}>{children}</Marker>;
}
