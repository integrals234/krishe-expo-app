import { Database } from '@nozbe/watermelondb';
import SQLiteAdapter from '@nozbe/watermelondb/adapters/sqlite';

import migrations from './migrations';
import { schema } from './schema';
import { LocalKilnBatch } from './models/LocalKilnBatch';

const adapter = new SQLiteAdapter({
  schema,
  migrations,
  dbName: 'krishe_carbon',
  jsi: true,
  onSetUpError: (error) => {
    console.error('[WatermelonDB] Adapter setup failed:', error);
  },
});

export const database = new Database({
  adapter,
  modelClasses: [LocalKilnBatch],
});
