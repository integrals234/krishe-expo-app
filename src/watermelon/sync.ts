import { Q } from '@nozbe/watermelondb';
import Constants from 'expo-constants';

import {
  base64DecodedLength,
  base64ToBytes,
  MIN_ENCRYPTED_BLOB_BYTES,
} from '../utils/base64';
import { database } from './database';
import { EncryptedBatch } from './models/EncryptedBatch';

/** SHA-256 fingerprint (first 16 hex) of the firmware dev AES key — for /health checks. */
const EXPECTED_KEY_FINGERPRINT = 'c98d20f2a794545c';

// ─── Configuration ────────────────────────────────────────────────────────────

const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, string>;

/**
 * Backend decryption gateway URL (Render in production).
 * Set EXPO_PUBLIC_BACKEND_SYNC_URL in .env — takes priority over app.json.
 * Accepts either the full path (…/api/sync) or the service root (…onrender.com).
 */
function resolveBackendSyncUrl(raw: string | undefined): string | undefined {
  if (!raw?.trim()) return undefined;
  const trimmed = raw.trim().replace(/\/+$/, '');
  return trimmed.endsWith('/api/sync') ? trimmed : `${trimmed}/api/sync`;
}

const BACKEND_SYNC_URL = resolveBackendSyncUrl(
  process.env['EXPO_PUBLIC_BACKEND_SYNC_URL'] ?? extra['backendSyncUrl'],
);

if (!BACKEND_SYNC_URL || BACKEND_SYNC_URL.includes('your-service')) {
  console.warn(
    '[Sync] BACKEND_SYNC_URL not configured. Set EXPO_PUBLIC_BACKEND_SYNC_URL ' +
      'to your Render URL, e.g. https://your-app.onrender.com/api/sync',
  );
}

// ─── Sync Engine ──────────────────────────────────────────────────────────────

async function verifyBackendKeyFingerprint(): Promise<string | undefined> {
  try {
    const healthUrl = BACKEND_SYNC_URL!.replace(/\/api\/sync$/, '/health');
    const res = await fetch(healthUrl);
    if (!res.ok) return `Backend health check failed: ${res.status}`;
    const data = (await res.json()) as { keyFingerprint?: string };
    if (!data.keyFingerprint) return undefined;
    if (data.keyFingerprint !== EXPECTED_KEY_FINGERPRINT) {
      return (
        `Backend AES key mismatch (fingerprint ${data.keyFingerprint}, ` +
        `expected ${EXPECTED_KEY_FINGERPRINT}). Update AES_SECRET_KEY on Render.`
      );
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** POSTs a single record to the backend in the WatermelonDB `changes` shape. */
async function pushSingleRecord(record: EncryptedBatch): Promise<
  | { ok: true }
  | { ok: false; corrupt: boolean; error: string; reason?: string; blobBytes?: number }
> {
  const payload = record.payloadBase64 ?? '';
  const blobBytes = base64DecodedLength(payload);

  // Locally reject clearly-truncated blobs before hitting the network.
  if (blobBytes < MIN_ENCRYPTED_BLOB_BYTES) {
    return {
      ok: false,
      corrupt: true,
      error: `"${record.sourceFilename}" is ${blobBytes} bytes (min ${MIN_ENCRYPTED_BLOB_BYTES}) — truncated/corrupt.`,
    };
  }

  let ivHex = '';
  try {
    ivHex = Array.from(base64ToBytes(payload).slice(0, 12))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    ivHex = 'invalid';
  }
  console.log('[Sync] Pushing record:', {
    source: record.sourceFilename,
    blobBytes,
    ivHex,
  });

  const body = {
    changes: {
      encrypted_batches: {
        created: [
          {
            id: record.id,
            kiln_id: record.kilnId,
            payload_base64: payload,
            source_filename: record.sourceFilename,
            created_at: record.createdAt.getTime(),
          },
        ],
        updated: [],
        deleted: [],
      },
    },
  };

  let response: Response;
  try {
    response = await fetch(BACKEND_SYNC_URL!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (netErr) {
    const msg = netErr instanceof Error ? netErr.message : String(netErr);
    return { ok: false, corrupt: false, error: `Network error: ${msg}` };
  }

  if (response.ok) return { ok: true };

  const text = await response.text().catch(() => '');

  // Pull the machine-readable fields out of the backend's JSON error body.
  let reason: string | undefined;
  let serverBlobBytes: number | undefined;
  try {
    const parsed = JSON.parse(text) as { reason?: string; blobBytes?: number };
    reason = parsed.reason;
    serverBlobBytes = parsed.blobBytes;
  } catch {
    // Non-JSON body — leave reason undefined.
  }

  // A decryption/invalid-json 403 means THIS blob is permanently un-decryptable.
  const isCorrupt =
    response.status === 403 &&
    (text.includes('decryption_failed') || text.includes('invalid_json'));

  return {
    ok: false,
    corrupt: isCorrupt,
    reason,
    blobBytes: serverBlobBytes,
    error: `${response.status} ${response.statusText}${text ? ` — ${text}` : ''}`,
  };
}

/**
 * Synchronises locally-queued encrypted batches with the backend.
 *
 * Push-only, one record at a time.  The backend is fail-closed: a single
 * corrupt blob in a multi-record POST aborts the entire batch.  By pushing
 * records individually, valid batches always upload and only genuinely
 * un-decryptable (truncated/corrupt) records fail — those are quarantined
 * and named so the user can delete + re-download just the bad ones.
 */
export async function syncToBackend(): Promise<{
  pushed: number;
  failed?: number;
  corruptFilenames?: string[];
  corruptDiagnostics?: string[];
  error?: string;
}> {
  if (!BACKEND_SYNC_URL || BACKEND_SYNC_URL.includes('your-service')) {
    return {
      pushed: 0,
      error:
        'Backend URL not configured. Set EXPO_PUBLIC_BACKEND_SYNC_URL to your Render URL.',
    };
  }

  const keyError = await verifyBackendKeyFingerprint();
  if (keyError) {
    console.error('[Sync]', keyError);
    return { pushed: 0, error: keyError };
  }

  const unsynced = await database
    .get<EncryptedBatch>('encrypted_batches')
    .query(Q.where('is_synced', false), Q.sortBy('created_at', Q.asc))
    .fetch();

  if (unsynced.length === 0) return { pushed: 0 };

  let pushed = 0;
  const corruptFilenames: string[] = [];
  const corruptDiagnostics: string[] = [];
  let lastNetworkError: string | undefined;

  for (const record of unsynced) {
    const result = await pushSingleRecord(record);

    if (result.ok) {
      await database.write(async () => {
        await record.update((r) => {
          r.isSynced = true;
        });
      });
      pushed++;
      continue;
    }

    if (result.corrupt) {
      console.warn(`[Sync] Corrupt batch "${record.sourceFilename}": ${result.error}`);
      corruptFilenames.push(record.sourceFilename);
      corruptDiagnostics.push(
        `${record.sourceFilename}: reason=${result.reason ?? 'unknown'}` +
          (result.blobBytes != null ? `, blobBytes=${result.blobBytes}` : ''),
      );
    } else {
      // Network/server error — stop; remaining records retry next time.
      lastNetworkError = result.error;
      console.error('[Sync] Aborting — network/server error:', result.error);
      break;
    }
  }

  console.info(
    `[Sync] Pushed ${pushed}, corrupt ${corruptFilenames.length}, ` +
      `of ${unsynced.length} unsynced.`,
  );

  let error: string | undefined;
  if (lastNetworkError) {
    error =
      pushed > 0
        ? `Uploaded ${pushed}, then hit a network/server error: ${lastNetworkError}`
        : `Could not reach the backend: ${lastNetworkError}`;
  } else if (corruptFilenames.length > 0) {
    error =
      `${corruptFilenames.length} batch(es) could not be decrypted and were skipped: ` +
      `${corruptFilenames.join(', ')}. The backend rejected these blobs (see console ` +
      `for the exact reason). They were encrypted with a key/firmware that no longer ` +
      `matches, so re-downloading the SAME file cannot fix them. Delete them, wipe the ` +
      `kiln flash (Clear Flash), then record a fresh batch.` +
      (pushed > 0 ? ` ${pushed} valid batch(es) uploaded successfully.` : '');
  }

  return {
    pushed,
    failed: corruptFilenames.length,
    corruptFilenames: corruptFilenames.length ? corruptFilenames : undefined,
    corruptDiagnostics: corruptDiagnostics.length ? corruptDiagnostics : undefined,
    error,
  };
}

// ─── Query Helpers ────────────────────────────────────────────────────────────

/** Returns all unsynced batches — useful for badge counts in the UI. */
export async function fetchUnsyncedBatches(): Promise<EncryptedBatch[]> {
  return database
    .get<EncryptedBatch>('encrypted_batches')
    .query(Q.where('is_synced', false))
    .fetch();
}

/** Returns all batches ordered by creation time (newest first). */
export async function fetchAllBatches(): Promise<EncryptedBatch[]> {
  return database
    .get<EncryptedBatch>('encrypted_batches')
    .query(Q.sortBy('created_at', Q.desc))
    .fetch();
}
