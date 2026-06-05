import { io } from 'socket.io-client';
import { getStoredAuthToken } from './api.js';

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || 'http://localhost:9080';

export function createSocket() {
  const token = getStoredAuthToken();
  return io(SOCKET_URL, {
    transports: ['websocket', 'polling'],
    auth: {
      token: token || undefined,
    },
  });
}
