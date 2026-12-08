export class ValidationError extends Error {
  constructor(message, code = 'INVALID_PAYLOAD') {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
    this.code = code;
  }
}

export const validateCoordinates = (lat, lng) => {
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { valid: false, error: 'Coordinates must be finite numbers' };
  }
  if (lat < -90 || lat > 90) return { valid: false, error: 'Latitude must be between -90 and 90' };
  if (lng < -180 || lng > 180) return { valid: false, error: 'Longitude must be between -180 and 180' };
  return { valid: true, lat, lng };
};

export const sanitizeUsername = (value) => {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name.length > 0 && name.length <= 50 && /^[a-zA-Z0-9_\- ]+$/.test(name) ? name : null;
};

export const sanitizeVehicleName = (value) => {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name.length > 0 && name.length <= 100 && /^[a-zA-Z0-9_\- ]+$/.test(name) ? name : null;
};

export const sanitizeLocation = (value) => {
  if (typeof value !== 'string') return null;
  const location = value.trim();
  return location.length > 0 && location.length <= 255 && /^[a-zA-Z0-9\s,.\-()&]+$/.test(location) ? location : null;
};

export const validateSpeed = (speed) => {
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0) {
    throw new ValidationError('Speed must be a finite, nonnegative number in km/h');
  }
  return speed;
};

export const validateHeading = (heading) => {
  if (typeof heading !== 'number' || !Number.isFinite(heading) || heading < 0 || heading > 360) {
    throw new ValidationError('Heading must be a finite number between 0 and 360');
  }
  return heading;
};

export function validateTripId(tripId) {
  if (typeof tripId !== 'string' || !/^[a-fA-F0-9]{24}$/.test(tripId)) {
    throw new ValidationError('Invalid trip ID', 'INVALID_TRIP_ID');
  }
  return tripId.toLowerCase();
}

export function validateTelemetry(data, now = Date.now()) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ValidationError('Telemetry must be an object');
  }
  const coordinates = validateCoordinates(data.lat, data.lng);
  if (!coordinates.valid) throw new ValidationError(coordinates.error);
  const observedAt = typeof data.observedAt === 'number'
    ? data.observedAt
    : typeof data.observedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(data.observedAt)
      ? Date.parse(data.observedAt)
      : NaN;
  if (!Number.isSafeInteger(observedAt) || observedAt > now + 5000 || observedAt < now - 30000) {
    throw new ValidationError('Observation must be within 30 seconds past and 5 seconds future', 'INVALID_OBSERVED_AT');
  }
  return {
    lat: coordinates.lat,
    lng: coordinates.lng,
    speed: validateSpeed(data.speed),
    heading: validateHeading(data.heading),
    observedAt,
    receivedAt: now,
  };
}
