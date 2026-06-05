const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:9080/api';
const AUTH_TOKEN_KEY = 'convoy_google_credential';
const AUTH_EXPIRES_KEY = 'convoy_google_expires_at';
const AUTH_PROFILE_KEY = 'convoy_auth_profile';
const EXPIRY_SKEW_MS = 60 * 1000;

function clearAuthStorage() {
  localStorage.removeItem(AUTH_TOKEN_KEY);
  localStorage.removeItem(AUTH_EXPIRES_KEY);
  localStorage.removeItem(AUTH_PROFILE_KEY);
}

function getAuthToken() {
  const token = localStorage.getItem(AUTH_TOKEN_KEY) || '';
  const expiresAt = Number(localStorage.getItem(AUTH_EXPIRES_KEY) || 0);

  if (token && expiresAt && Date.now() + EXPIRY_SKEW_MS >= expiresAt) {
    clearAuthStorage();
    return '';
  }

  return token;
}

export function storeAuthSession({ token, expiresAt, profile }) {
  if (token) {
    localStorage.setItem(AUTH_TOKEN_KEY, token);
  }

  if (expiresAt) {
    localStorage.setItem(AUTH_EXPIRES_KEY, String(expiresAt));
  }

  if (profile) {
    localStorage.setItem(AUTH_PROFILE_KEY, JSON.stringify(profile));
  }
}

export function clearAuthSession() {
  clearAuthStorage();
}

export function getStoredAuthToken() {
  return getAuthToken();
}

export function getStoredAuthProfile() {
  try {
    const stored = localStorage.getItem(AUTH_PROFILE_KEY);
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

async function request(path, options = {}) {
  const token = getAuthToken();
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
    credentials: 'include',
    ...options,
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    if (response.status === 401 && data.message === 'Token expired') {
      clearAuthStorage();
    }
    throw new Error(data.message || 'Request failed');
  }

  return data;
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
    // If server created a sessionToken and set a cookie, the client doesn't
    // need to store the Google token. If sessionToken is null, fall back to
    // storing the Google token in localStorage for auth headers.
    if (data.sessionToken) {
      // store profile only
      storeAuthSession({ profile: data.profile });
    } else if (data.googleToken) {
      storeAuthSession({ token: data.googleToken, expiresAt: data.expiresAt, profile: data.profile });
    }
    return data;
  });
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