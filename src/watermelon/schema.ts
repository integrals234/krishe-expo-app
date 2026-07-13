import { appSchema, tableSchema } from '@nozbe/watermelondb';

/**
 * WatermelonDB schema — version 2.
 *
 * Table: local_kiln_batches
 * Plain JSON kiln batches downloaded over BLE and synced directly to Supabase.
 */
export const schema = appSchema({
  version: 2,
  tables: [
    tableSchema({
      name: 'local_kiln_batches',
      columns: [
        { name: 'batch_name', type: 'string', isIndexed: true },
        { name: 'kiln_id', type: 'string', isIndexed: true },
        { name: 'source_filename', type: 'string', isIndexed: true },
        { name: 'created_at', type: 'string' },
        { name: 'duration_seconds', type: 'number' },
        { name: 'latitude', type: 'number' },
        { name: 'longitude', type: 'number' },
        { name: 'data_points_json', type: 'string' },
        { name: 'is_synced', type: 'boolean', isIndexed: true },
        { name: 'received_at', type: 'number' },
      ],
    }),
  ],
});
