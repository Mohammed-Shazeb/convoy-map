import { io } from 'socket.io-client';

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || 'http://localhost:9080';

export function createSocket() {
  return io(SOCKET_URL, {
    transports: ['websocket', 'polling'],
    withCredentials: true,
  });
}
