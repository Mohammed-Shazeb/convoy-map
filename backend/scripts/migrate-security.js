import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { configureDns } from '../utils/dns.js';

async function ensureUniqueIndex(collection, key, options) {
  const indexes = await collection.listIndexes().toArray().catch((error) => {
    if (error.code === 26) return []; // A fresh database may not have this collection yet.
    throw error;
  });
  const existing = indexes.find((index) => index.unique === true &&
    isDeepStrictEqual(Object.entries(index.key), Object.entries(key)) &&
    isDeepStrictEqual(index.partialFilterExpression, options.partialFilterExpression));
  // Reuse the existing name, but let MongoDB validate all index options rather than ignoring conflicts.
  await collection.createIndex(key, { ...options, unique: true, name: existing?.name ?? options.name });
}

export async function migrateSecurity(db, apply = false) {
  const users = db.collection('users');
  const trips = db.collection('trips');
  const duplicateCodes = await trips.aggregate([
    { $group: { _id: '$tripCode', count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $limit: 1 },
  ], { maxTimeMS: 10000 }).toArray();
  if (duplicateCodes.length) throw new Error('Duplicate trip codes must be resolved before migration; no records were removed');
  const duplicates = await users.aggregate([
    { $match: { tripId: { $type: 'objectId' } } },
    { $group: { _id: { tripId: '$tripId', authSub: '$authSub' }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $limit: 1 },
  ], { maxTimeMS: 10000 }).toArray();
  if (duplicates.length) throw new Error('Duplicate trip memberships must be resolved before migration; no records were removed');
  const missing = await users.countDocuments({ $or: [
    { membershipEpoch: { $exists: false } },
    { locationVersion: { $exists: false } },
    { telemetryEnabled: { $exists: false } },
  ] });
  if (!apply) return { readyForMigration: true, membershipsNeedingBackfill: missing };

  await ensureUniqueIndex(trips, { tripCode: 1 }, { name: 'convoy_unique_trip_code' });
  await ensureUniqueIndex(users, { tripId: 1, authSub: 1 }, {
    name: 'convoy_unique_trip_membership',
    partialFilterExpression: { tripId: { $type: 'objectId' } },
  });
  await users.updateMany({ membershipEpoch: { $exists: false } }, { $set: { membershipEpoch: 1 } });
  await users.updateMany({ locationVersion: { $exists: false } }, { $set: { locationVersion: 0 } });
  const activeTrips = trips.find({ status: 'active' }, { projection: { _id: 1 } });
  try {
    for await (const trip of activeTrips) {
      await users.updateMany({ tripId: trip._id, telemetryEnabled: { $exists: false } }, { $set: { telemetryEnabled: true } });
    }
  } finally { await activeTrips.close(); }
  await users.updateMany({ telemetryEnabled: { $exists: false } }, { $set: { telemetryEnabled: false } });
  await trips.updateMany({ revision: { $exists: false } }, { $set: { revision: 0 } });
  return { applied: true, backfilledMemberships: missing };
}

async function main() {
  try {
    await import('dotenv/config');
    configureDns();
    const args = new Set(process.argv.slice(2));
    if ([...args].some((arg) => !['--check', '--apply', '--maintenance'].includes(arg))) throw new Error('Use --check or --apply --maintenance');
    if (args.has('--check') && args.has('--apply')) throw new Error('Choose either --check or --apply');
    const apply = args.has('--apply');
    if (apply && !args.has('--maintenance')) throw new Error('Stop all application instances, take a backup, then use --apply --maintenance');
    if (!process.env.MONGO_URI) throw new Error('MONGO_URI must be configured');
    await mongoose.connect(process.env.MONGO_URI, {
      autoIndex: false,
      serverSelectionTimeoutMS: 3000,
      connectTimeoutMS: 3000,
      socketTimeoutMS: 30000,
      family: 4,
    });
    const result = await migrateSecurity(mongoose.connection.db, apply);
    console.log(JSON.stringify(result));
  } catch (error) {
    const safeMessages = new Set([
      'Duplicate trip codes must be resolved before migration; no records were removed',
      'Duplicate trip memberships must be resolved before migration; no records were removed',
      'Use --check or --apply --maintenance', 'Choose either --check or --apply',
      'Stop all application instances, take a backup, then use --apply --maintenance', 'MONGO_URI must be configured',
    ]);
    console.error(safeMessages.has(error.message) ? error.message : 'Security migration failed; inspect database health and index compatibility');
    process.exitCode = 1;
  } finally {
    try { await mongoose.disconnect(); }
    catch { process.exitCode = 1; }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch(() => { console.error('Security migration failed'); process.exitCode = 1; });
}
