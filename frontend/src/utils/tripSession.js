const TRIP_SESSION_PREFIX = 'convoy_trip_session:';

function getTripSessionKey(tripId) {
  return `${TRIP_SESSION_PREFIX}${tripId}`;
}

export function saveTripSession(session) {
  if (!session?.tripId) return;

  try {
    const existing = getTripSession(session.tripId) || {};
    const updates = Object.fromEntries(
      Object.entries(session).filter(([, value]) => value !== undefined)
    );

    localStorage.setItem(
      getTripSessionKey(session.tripId),
      JSON.stringify({ ...existing, ...updates, tripId: String(session.tripId) })
    );
  } catch {
    // Trip recovery is best-effort; navigation state still covers the current visit.
  }
}

export function getTripSession(tripId) {
  if (!tripId) return null;

  try {
    const stored = localStorage.getItem(getTripSessionKey(tripId));
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

export function resolveCurrentParticipant(participants, { userId, username } = {}) {
  if (!Array.isArray(participants)) return null;

  if (userId) {
    const byId = participants.find((participant) => String(participant.userId) === String(userId));
    if (byId) return byId;
  }

  const normalizedUsername = String(username || '').trim().toLowerCase();
  if (!normalizedUsername) return null;

  const byName = participants.filter(
    (participant) => String(participant.username || '').trim().toLowerCase() === normalizedUsername
  );

  return byName.length === 1 ? byName[0] : null;
}
