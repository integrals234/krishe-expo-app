import { Q } from '@nozbe/watermelondb';

import {
  checkBatchSyncedInSupabase,
  syncBatchToSupabase,
} from '../services/SupabaseService';
import { localBatchToKilnBatch } from './batchService';
import { database } from './database';
import { LocalKilnBatch } from './models/LocalKilnBatch';

/**
 * Uploads locally queued kiln batches directly to Supabase (no backend gateway).
 */
export async function syncToSupabase(): Promise<{
  pushed: number;
  skipped: number;
  failed?: number;
  failedFilenames?: string[];
  error?: string;
}> {
  const unsynced = await database
    .get<LocalKilnBatch>('local_kiln_batches')
    .query(Q.where('is_synced', false), Q.sortBy('received_at', Q.asc))
    .fetch();

  if (unsynced.length === 0) return { pushed: 0, skipped: 0 };

  let pushed = 0;
  let skipped = 0;
  const failedFilenames: string[] = [];
  let lastError: string | undefined;

  for (const record of unsynced) {
    const batch = localBatchToKilnBatch(record);

    try {
      const alreadyInCloud = await checkBatchSyncedInSupabase(batch.batchName);
      if (alreadyInCloud) {
        await database.write(async () => {
          await record.update((r) => {
            r.isSynced = true;
          });
        });
        skipped++;
        continue;
      }

      await syncBatchToSupabase(batch);

      await database.write(async () => {
        await record.update((r) => {
          r.isSynced = true;
        });
      });
      pushed++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);

      if (msg === 'OFFLINE') {
        lastError = 'No internet connection. Connect and try again.';
        break;
      }

      // Unique constraint / duplicate batch_name — treat as synced.
      if (msg.includes('duplicate') || msg.includes('23505')) {
        await database.write(async () => {
          await record.update((r) => {
            r.isSynced = true;
          });
        });
        skipped++;
        continue;
      }

      console.error(`[Sync] Failed "${record.sourceFilename}":`, msg);
      failedFilenames.push(record.sourceFilename);
      lastError = msg;
    }
  }

  console.info(
    `[Sync] Pushed ${pushed}, skipped ${skipped}, failed ${failedFilenames.length} ` +
      `of ${unsynced.length} unsynced.`,
  );

  let error: string | undefined;
  if (lastError) {
    if (failedFilenames.length > 0) {
      error =
        `${failedFilenames.length} batch(es) failed to upload: ` +
        `${failedFilenames.join(', ')}. ${lastError}`;
    } else {
      error = lastError;
    }
  } else if (pushed === 0 && skipped === 0 && failedFilenames.length === 0) {
    error = 'Nothing was uploaded.';
  }

  return {
    pushed,
    skipped,
    failed: failedFilenames.length || undefined,
    failedFilenames: failedFilenames.length ? failedFilenames : undefined,
    error,
  };
}

export async function fetchUnsyncedBatches(): Promise<LocalKilnBatch[]> {
  return database
    .get<LocalKilnBatch>('local_kiln_batches')
    .query(Q.where('is_synced', false))
    .fetch();
}

export async function fetchAllBatches(): Promise<LocalKilnBatch[]> {
  return database
    .get<LocalKilnBatch>('local_kiln_batches')
    .query(Q.sortBy('received_at', Q.desc))
    .fetch();
}
