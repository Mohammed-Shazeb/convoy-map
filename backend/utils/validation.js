// Coordinate validation utility
export const validateCoordinates = (lat, lng) => {
  const latNum = Number(lat);
  const lngNum = Number(lng);
  
  if (Number.isNaN(latNum) || Number.isNaN(lngNum)) {
    return { valid: false, error: 'Coordinates must be valid numbers' };
  }
  
  if (latNum < -90 || latNum > 90) {
    return { valid: false, error: 'Latitude must be between -90 and 90' };
  }
  
  if (lngNum < -180 || lngNum > 180) {
    return { valid: false, error: 'Longitude must be between -180 and 180' };
  }
  
  if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) {
    return { valid: false, error: 'Coordinates must be finite numbers' };
  }
  
  return { valid: true, lat: latNum, lng: lngNum };
};

// Username sanitization
export const sanitizeUsername = (username) => {
  if (!username || typeof username !== 'string') {
    return null;
  }
  
  const trimmed = username.trim();
  
  // Max 50 characters, alphanumeric, spaces, underscores, hyphens
  if (trimmed.length === 0 || trimmed.length > 50) {
    return null;
  }
  
  if (!/^[a-zA-Z0-9_\- ]+$/.test(trimmed)) {
    return null;
  }
  
  return trimmed;
};

// Vehicle name sanitization
export const sanitizeVehicleName = (name) => {
  if (!name || typeof name !== 'string') {
    return null;
  }
  
  const trimmed = name.trim();
  
  // Max 100 characters, alphanumeric, spaces, underscores, hyphens
  if (trimmed.length === 0 || trimmed.length > 100) {
    return null;
  }
  
  if (!/^[a-zA-Z0-9_\- ]+$/.test(trimmed)) {
    return null;
  }
  
  return trimmed;
};

// Location string validation (source/destination)
export const sanitizeLocation = (location) => {
  if (!location || typeof location !== 'string') {
    return null;
  }
  
  const trimmed = location.trim();
  
  if (trimmed.length === 0 || trimmed.length > 255) {
    return null;
  }
  
  // Allow alphanumeric, spaces, commas, periods, hyphens
  if (!/^[a-zA-Z0-9\s,.\-()&]+$/.test(trimmed)) {
    return null;
  }
  
  return trimmed;
};

// Speed validation
export const validateSpeed = (speed) => {
  const speedNum = Number(speed) || 0;
  
  if (speedNum < 0 || speedNum > 500) {
    return 0; // Default to 0 if invalid
  }
  
  return Math.round(speedNum * 100) / 100; // 2 decimal places
};

// Heading validation (0-360 degrees)
export const validateHeading = (heading) => {
  const headingNum = Number(heading) || 0;
  
  if (Number.isNaN(headingNum) || !Number.isFinite(headingNum)) {
    return 0;
  }
  
  // Normalize to 0-360 range
  const normalized = headingNum % 360;
  return normalized < 0 ? normalized + 360 : normalized;
};
