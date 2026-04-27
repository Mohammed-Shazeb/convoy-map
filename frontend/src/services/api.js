const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:9080/api';

function getAuthToken() {
  return localStorage.getItem('convoy_google_credential') || '';
}

async function request(path, options = {}) {
  const token = getAuthToken();
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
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

export function reverseGeocode(lat, lon) {
  return request(`/reverse-geocode?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`);
}

export function getRoute(from, to) {
  return request(`/route?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
}