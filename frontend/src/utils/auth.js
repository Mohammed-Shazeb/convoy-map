import { getStoredAuthProfile } from '../services/api.js';

export function isAuthenticated() {
  // Cached profile is only a UX hint; the server validates the session cookie.
  return Boolean(getStoredAuthProfile());
}
