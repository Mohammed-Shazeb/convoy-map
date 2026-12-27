import { io } from 'socket.io-client';

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || 'http://localhost:9080';

export function createSocket(direct = false) {
  if (direct && import.meta.env.VITE_DIRECT_SOCKET_URL) {
    return io(import.meta.env.VITE_DIRECT_SOCKET_URL, {
      transports: ['websocket'],
      forceNew: true,
      auth: async (done) => {
        try {
          const response = await fetch('/api/socket-ticket', {
            method: 'POST', credentials: 'same-origin', signal: AbortSignal.timeout(8000),
          });
          if (response.ok) return done(await response.json());
          if (response.status === 401) return done({});
        } catch { /* Connection errors trigger the normal retry path. */ }
        done({ retry: true });
      },
    });
  }
  return io(SOCKET_URL, {
    // Vercel forwards HTTP polling to Render under the same cookie origin.
    transports: import.meta.env.VITE_SOCKET_POLLING === 'true' ? ['polling'] : ['websocket', 'polling'],
    withCredentials: true,
  });
}
