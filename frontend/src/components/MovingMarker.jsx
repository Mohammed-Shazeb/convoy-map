import { useEffect, useRef, useState } from 'react';
import { Marker, useMap } from 'react-leaflet';
import { interpolatePosition } from '../utils/liveTracking.js';

export default function MovingMarker({ position, observedAt, fresh, local, icon, children }) {
  const markerRef = useRef(null);
  const map = useMap();
  const previousArrival = useRef(0);
  const cadence = useRef(520);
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
    // Spend less time animating an already delayed observation.
    const age = Number.isFinite(observedAt) ? Math.max(0, Date.now() - observedAt) : 0;
    const duration = local ? Math.min(950, cadence.current * 1.04)
      : Math.max(100, Math.min(570, cadence.current * 1.04, 905 - age));
    const element = marker.getElement();
    const tick = (now) => {
      const t = Math.min(1, Math.max(0, (now - start) / duration));
      // Move promptly, then ease through the last part if a packet arrives late.
      const progress = local ? t : t * (1.55 - 0.55 * t);
      const point = interpolatePosition(from, target, progress);
      marker.setLatLng(point);
      // Leaflet rounds layer positions to whole pixels. Restore the fractional
      // part during motion so slow vehicles can move on every rendered frame.
      if (element) {
        const pixel = map.project(point);
        element.style.translate = `${pixel.x - Math.round(pixel.x)}px ${pixel.y - Math.round(pixel.y)}px`;
      }
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    const finish = () => { cancelAnimationFrame(frame); if (element) element.style.translate = ''; marker.setLatLng(target); };
    const visibility = () => { if (document.hidden) finish(); };
    frame = requestAnimationFrame(tick);
    reduced.addEventListener('change', finish);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      cancelAnimationFrame(frame);
      if (element && marker.getElement() !== element) element.style.translate = '';
      reduced.removeEventListener('change', finish);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [lat, lng, fresh, local, map, observedAt]);
  return <Marker ref={markerRef} position={initialPosition} icon={icon}>{children}</Marker>;
}
