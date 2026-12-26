const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:9080/api';
const AUTH_PROFILE_KEY = 'convoy_auth_profile';

function clearLegacyAuthStorage() {
  // Discard credentials cached before the HttpOnly cookie-session migration.
  localStorage.removeItem('convoy_google_credential');
  localStorage.removeItem('convoy_google_expires_at');
}

function clearAuthStorage() {
  clearLegacyAuthStorage();
  localStorage.removeItem(AUTH_PROFILE_KEY);
}

function storeAuthProfile(profile) {
  if (profile) {
    localStorage.setItem(AUTH_PROFILE_KEY, JSON.stringify(profile));
  }
}

export function getStoredAuthProfile() {
  try {
    clearLegacyAuthStorage();
    const stored = localStorage.getItem(AUTH_PROFILE_KEY);
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

export function getScopedStorageKey(baseKey) {
  const profile = getStoredAuthProfile();
  const identity = (profile?.email || profile?.sub || 'anonymous').toString().trim().toLowerCase();
  return `${baseKey}:${identity}`;
}

async function request(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), path.endsWith('/location') ? 6000 : 20000);
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      credentials: 'include',
    });

    let data;
    try { data = await response.json(); }
    catch (error) {
      if (controller.signal.aborted) throw error;
      throw new Error('The server returned an unreadable response. Please try again.');
    }
    if (!response.ok) throw new Error(data.message || 'Request failed');
    return data;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('The connection timed out. Check your connection and try again.');
    }
    if (error instanceof TypeError) {
      throw new Error('Unable to connect. Check your internet connection and try again.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export function createTrip(payload) {
  return request('/trips/create', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function googleLogin(payload) {
  return request('/auth/google', {
    method: 'POST',
    body: JSON.stringify(payload),
  }).then((data) => {
    clearAuthStorage();
    storeAuthProfile(data.profile);
    return data;
  });
}

export async function logout() {
  const data = await request('/users/logout', { method: 'POST' });
  clearAuthStorage();
  return data;
}

export function joinTrip(payload) {
  return request('/trips/join', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function getTripStatus(tripId) {
  return request(`/trips/${tripId}/status`);
}

export function startTrip(tripId, payload) {
  return request(`/trips/${tripId}/start`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function endTrip(tripId, payload) {
  return request(`/trips/${tripId}/end`, {
    method: 'POST',
    body: JSON.stringify(payload || {}),
  });
}

export function getTripByCode(tripCode) {
  return request(`/trips/code/${encodeURIComponent(tripCode)}`);
}

export function getParticipants(tripId) {
  return request(`/trips/${tripId}/participants`);
}

export function getLiveLocations(tripId) {
  return request(`/trips/${tripId}/locations`);
}

export function updateLocation(tripId, payload) {
  return request(`/trips/${tripId}/location`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function searchLocations(query) {
  return request(`/suggest?q=${encodeURIComponent(query)}`);
}

export function geocodeLocation(query) {
  return request(`/geocode?q=${encodeURIComponent(query)}`);
}

export function reverseGeocode(lat, lon) {
  return request(`/reverse-geocode?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`);
}

export function getRoute(from, to) {
  return request(`/route?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
}

export function getRouteByCoords(fromLat, fromLng, toLat, toLng) {
  return request(
    `/route?fromLat=${encodeURIComponent(fromLat)}&fromLng=${encodeURIComponent(fromLng)}&toLat=${encodeURIComponent(
      toLat
    )}&toLng=${encodeURIComponent(toLng)}`
  );
}
