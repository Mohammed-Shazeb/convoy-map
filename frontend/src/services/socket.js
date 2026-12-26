import { io } from 'socket.io-client';

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || 'http://localhost:9080';

export function createSocket() {
  return io(SOCKET_URL, {
    // Vercel forwards HTTP polling to Render under the same cookie origin.
    transports: import.meta.env.VITE_SOCKET_POLLING === 'true' ? ['polling'] : ['websocket', 'polling'],
    withCredentials: true,
  });
}
