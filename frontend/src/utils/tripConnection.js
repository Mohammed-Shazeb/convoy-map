// Every retry still goes through server authentication and membership checks.
export function bindTripConnection(socket, { tripId, onReady, onState, onError }, timers = globalThis) {
  let disposed = false;
  let blocked = false;
  let timer;
  let attempt = 0;
  let generation = 0;
  socket.convoyBlocked = false;
  const clear = () => { timers.clearTimeout(timer); timer = undefined; };
  const retry = () => {
    if (disposed || blocked || timer !== undefined) return;
    onState('reconnecting');
    timer = timers.setTimeout(() => {
      timer = undefined;
      if (disposed || blocked) return;
      if (socket.connected) join();
      else socket.connect();
    }, Math.min(30000, 1000 * 2 ** Math.min(attempt++, 5)));
  };
  const stop = (message) => {
    blocked = true;
    socket.convoyBlocked = true;
    generation++;
    clear();
    socket.convoyJoined = false;
    onState('blocked');
    onError(message);
    socket.disconnect();
  };
  const join = () => {
    if (disposed || blocked) return;
    const current = ++generation;
    socket.convoyJoined = false;
    socket.timeout(5000).emit('join-trip-room', tripId, (error, result) => {
      if (disposed || blocked || current !== generation || !socket.connected) return;
      if (!error && result?.ok) {
        clear(); attempt = 0; socket.convoyJoined = true;
        onState('connected'); onError(''); onReady();
      } else if (['UNAUTHORIZED', 'FORBIDDEN', 'MEMBERSHIP_CHANGED'].includes(result?.error)) {
        stop('Your trip access has changed. Return home and sign in again.');
      } else retry();
    });
  };
  const disconnect = (reason) => {
    generation++; socket.convoyJoined = false;
    if (disposed || blocked || reason === 'io client disconnect') return;
    retry();
  };
  const error = (failure) => {
    socket.convoyJoined = false;
    if (disposed || blocked) return;
    if (failure.data?.code === 'UNAUTHORIZED') stop('Your session has expired. Return home and sign in again.');
    else retry();
  };
  socket.on('connect', join);
  socket.on('disconnect', disconnect);
  socket.on('connect_error', error);
  if (socket.connected) join();
  return () => {
    disposed = true; generation++; clear(); socket.convoyJoined = false;
    socket.off('connect', join); socket.off('disconnect', disconnect); socket.off('connect_error', error);
  };
}
