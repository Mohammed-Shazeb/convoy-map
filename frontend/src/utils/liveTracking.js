export const STALE_AFTER_MS = 25000;
export const SEND_INTERVAL_MS = 2000;

export function normalizeLocation(entry) {
  if (!entry) return null;
  const lat = entry.location?.lat ?? entry.lat ?? entry.latitude;
  const lng = entry.location?.lng ?? entry.lng ?? entry.longitude;
  if (lat == null || lng == null || lat === '' || lng === '') return null;
  const coords = [Number(lat), Number(lng)];
  return coords.every(Number.isFinite) && Math.abs(coords[0]) <= 90 && Math.abs(coords[1]) <= 180 ? coords : null;
}

export function isLocationFresh(entry, now = Date.now()) {
  const timestamp = entry.observedAt ?? entry.lastLocationUpdate ?? entry.timestamp;
  const time = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
  return Boolean(normalizeLocation(entry) && Number.isFinite(time) && time <= now + 5000 && now - time <= STALE_AFTER_MS);
}

export function mergeLocations(locations = []) {
  const result = new Map();
  for (const entry of locations || []) {
    if (!entry?.userId) continue;
    const key = String(entry.userId);
    const old = result.get(key);
    const epoch = entry.membershipEpoch ?? 0;
    const oldEpoch = old?.membershipEpoch ?? 0;
    if (!old || epoch > oldEpoch || (epoch === oldEpoch && (entry.locationVersion ?? 0) >= (old.locationVersion ?? 0))) {
      result.set(key, epoch === oldEpoch ? { ...old, ...entry } : { ...entry });
    }
  }
  return [...result.values()];
}

export function interpolatePosition(from, to, progress) {
  const t = Math.max(0, Math.min(1, progress));
  const deltaLng = ((to[1] - from[1] + 540) % 360) - 180;
  return [from[0] + (to[0] - from[0]) * t, ((from[1] + deltaLng * t + 540) % 360) - 180];
}

export function escapeMarkerLabel(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
