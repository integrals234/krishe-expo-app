import { Q } from '@nozbe/watermelondb';

import { KilnBatch } from '../types/kiln';
import { database } from './database';
import { LocalKilnBatch } from './models/LocalKilnBatch';

export function localBatchToKilnBatch(record: LocalKilnBatch): KilnBatch {
  return {
    batchName: record.batchName,
    kilnId: record.kilnId,
    location: { latitude: record.latitude, longitude: record.longitude },
    createdAt: record.createdAt,
    durationSeconds: record.durationSeconds,
    dataPoints: JSON.parse(record.dataPointsJson),
    isSynced: record.isSynced,
  };
}

/**
 * Persists one parsed kiln batch to local WatermelonDB storage.
 * Idempotent on `sourceFilename` — re-downloads update the row if not yet synced.
 */
export async function queueKilnBatch(
  kilnId: string,
  sourceFilename: string,
  batch: KilnBatch,
): Promise<LocalKilnBatch | null> {
  if (!batch.dataPoints?.length) {
    throw new Error(`"${sourceFilename}" has no temperature readings.`);
  }

  const existing = await database
    .get<LocalKilnBatch>('local_kiln_batches')
    .query(Q.where('source_filename', sourceFilename))
    .fetch();

  const dataPointsJson = JSON.stringify(batch.dataPoints);

  if (existing.length > 0) {
    const record = existing[0];

    if (record.isSynced) {
      console.info(
        `[WatermelonDB] "${sourceFilename}" already synced (id=${record.id}). Skipping.`,
      );
      return null;
    }

    console.info(
      `[WatermelonDB] "${sourceFilename}" already queued (id=${record.id}). Updating.`,
    );
    await database.write(async () => {
      await record.update((r) => {
        r.batchName = batch.batchName;
        r.kilnId = kilnId;
        r.createdAt = batch.createdAt;
        r.durationSeconds = batch.durationSeconds;
        r.latitude = batch.location.latitude;
        r.longitude = batch.location.longitude;
        r.dataPointsJson = dataPointsJson;
        r.isSynced = false;
      });
    });
    return record;
  }

  return database.write(async () => {
    return database.get<LocalKilnBatch>('local_kiln_batches').create((record) => {
      record.batchName = batch.batchName;
      record.kilnId = kilnId;
      record.sourceFilename = sourceFilename;
      record.createdAt = batch.createdAt;
      record.durationSeconds = batch.durationSeconds;
      record.latitude = batch.location.latitude;
      record.longitude = batch.location.longitude;
      record.dataPointsJson = dataPointsJson;
      record.isSynced = false;
    });
  });
}

export async function deleteLocalBatch(id: string): Promise<void> {
  await database.write(async () => {
    const record = await database.get<LocalKilnBatch>('local_kiln_batches').find(id);
    await record.destroyPermanently();
  });
}

/** Deletes local batches by flash filename (e.g. invalid JSON re-download cleanup). */
export async function deleteBatchesByFilenames(filenames: string[]): Promise<number> {
  if (filenames.length === 0) return 0;

  const records = await database
    .get<LocalKilnBatch>('local_kiln_batches')
    .query(Q.where('source_filename', Q.oneOf(filenames)))
    .fetch();

  if (records.length === 0) return 0;

  await database.write(async () => {
    for (const record of records) {
      await record.destroyPermanently();
    }
  });

  return records.length;
}
