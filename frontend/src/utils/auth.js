import { getStoredAuthToken, getStoredAuthProfile } from '../services/api.js';

export function isAuthenticated() {
  // Consider user authenticated if we have a stored Google token OR a stored profile
  // (profile is saved when server issues a session cookie).
  return Boolean(getStoredAuthToken() || getStoredAuthProfile());
}
