import { Database } from '@nozbe/watermelondb';
import SQLiteAdapter from '@nozbe/watermelondb/adapters/sqlite';

import { schema } from './schema';
import { EncryptedBatch } from './models/EncryptedBatch';

/**
 * SQLite adapter backed by the native WatermelonDB JSI bridge.
 *
 * `jsi: true` — uses the C++ JSI bridge instead of the old async bridge.
 *   Up to 3× faster for batch reads/writes.  Requires the native module to be
 *   properly linked via the @morrowdigital/watermelondb-expo-plugin in app.json.
 *   If you see JSI-related crashes during development, set `jsi: false` to fall
 *   back to the bridge adapter while you diagnose.
 *
 * `onSetUpError` — called if the database fails to open (corrupted file,
 *   incompatible schema version, etc.).  Log + alert the user to reinstall.
 */
const adapter = new SQLiteAdapter({
  schema,
  dbName: 'krishe_carbon',
  jsi: true,
  onSetUpError: (error) => {
    console.error('[WatermelonDB] Adapter setup failed:', error);
  },
});

/**
 * Singleton Database instance.
 *
 * Import this wherever you need to read, write, or query records.
 * Wrap this in <DatabaseProvider database={database}> in App.tsx so
 * WatermelonDB's React context is available to all screens.
 */
export const database = new Database({
  adapter,
  modelClasses: [EncryptedBatch],
});
