import {
  schemaMigrations,
  createTable,
  unsafeExecuteSql,
} from '@nozbe/watermelondb/Schema/migrations';

export default schemaMigrations({
  migrations: [
    {
      toVersion: 2,
      steps: [
        unsafeExecuteSql('DROP TABLE IF EXISTS encrypted_batches;'),
        createTable({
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
    },
  ],
});
