import { Q } from '@nozbe/watermelondb';

import { bytesToBase64, base64DecodedLength, MIN_ENCRYPTED_BLOB_BYTES } from '../utils/base64';
import { database } from './database';
import { EncryptedBatch } from './models/EncryptedBatch';

export { bytesToBase64 };

// ─── Insertion Helper ─────────────────────────────────────────────────────────

/**
 * Persists one AES-256-GCM encrypted batch blob to local WatermelonDB storage.
 *
 * The function is idempotent with respect to `sourceFilename`: if a record
 * with the same filename already exists, the write is skipped and `null` is
 * returned.  This prevents duplicate rows when the same .enc file is
 * re-downloaded (e.g. after a failed sync that didn't delete the flash file).
 *
 * @param kilnId         Device identifier read from the KILN_ID BLE characteristic.
 * @param sourceFilename Filename on the ESP32 flash, e.g. "batch_3.enc".
 *                       Acts as a deduplication key.
 * @param base64Payload  The raw .enc binary blob encoded with bytesToBase64().
 *
 * @returns The newly created EncryptedBatch record, or null if skipped.
 *
 * ── Integration with react-native-ble-plx ────────────────────────────────────
 *
 * Call this function IMMEDIATELY AFTER the BLE EOF sentinel is received and
 * the binary accumulation is complete.  In your existing download flow:
 *
 *   // ▼ DashboardScreen.tsx — inside handleDownload(), in the per-file loop:
 *
 *   const rawBytes: Uint8Array = await bleService.downloadFile(
 *     connectedDevice,
 *     filename,                      // e.g. "batch_3.enc"
 *     (rx, total) => setDownloadProgress(rx, total),
 *   );
 *
 *   // Skip the empty sentinel (plain JSON sent when no data exists).
 *   // The ESP32 sends "{batch_name: 'none', ...}" as plain JSON; its first
 *   // byte is 0x7B ('{').  Encrypted payloads never start with 0x7B.
 *   if (rawBytes.length === 0 || rawBytes[0] === 0x7b) {
 *     continue;  // no real data — skip
 *   }
 *
 *   // Convert binary blob to Base64 (no decryption — the app is blind).
 *   const base64 = bytesToBase64(rawBytes);
 *
 *   // ▼ THIS IS WHERE YOU CALL queueEncryptedBatch ─────────────────────────
 *   const queued = await queueEncryptedBatch(kilnId, filename, base64);
 *   if (queued) savedCount++;
 *   // ───────────────────────────────────────────────────────────────────────
 *
 *   // Optionally trigger an immediate sync attempt:
 *   // syncToBackend().catch(console.warn);
 *
 * ── Integration with raw NimBLE/BLE-PLX characteristic listener ─────────────
 *
 *   // Inside device.monitorCharacteristicForService() callback,
 *   // after you detect the 0x00 EOF byte in your accumulation buffer:
 *
 *   if (byteBuffer[byteBuffer.length - 1] === 0x00) {
 *     const payload = new Uint8Array(byteBuffer.slice(0, -1));  // strip EOF
 *     const base64 = bytesToBase64(payload);
 *     queueEncryptedBatch(kilnId, filename, base64).catch(console.error);
 *   }
 */
export async function queueEncryptedBatch(
  kilnId: string,
  sourceFilename: string,
  base64Payload: string,
): Promise<EncryptedBatch | null> {
  const blobBytes = base64DecodedLength(base64Payload);
  if (blobBytes < MIN_ENCRYPTED_BLOB_BYTES) {
    throw new Error(
      `"${sourceFilename}" blob is ${blobBytes} bytes (min ${MIN_ENCRYPTED_BLOB_BYTES}). ` +
        'Download failed or payload was truncated.',
    );
  }

  // ── Idempotency check ───────────────────────────────────────────────────────
  const existing = await database
    .get<EncryptedBatch>('encrypted_batches')
    .query(Q.where('source_filename', sourceFilename))
    .fetch();

  if (existing.length > 0) {
    const record = existing[0];

    if (record.isSynced) {
      console.info(
        `[WatermelonDB] "${sourceFilename}" already synced (id=${record.id}). Skipping.`,
      );
      return null;
    }

    // Re-download after a failed sync or a BLE fix — replace the stored blob.
    console.info(
      `[WatermelonDB] "${sourceFilename}" already queued (id=${record.id}). Updating payload.`,
    );
    await database.write(async () => {
      await record.update((r) => {
        r.kilnId = kilnId;
        r.payloadBase64 = base64Payload;
        r.isSynced = false;
      });
    });
    return record;
  }

  // ── Write ───────────────────────────────────────────────────────────────────
  return database.write(async () => {
    return database.get<EncryptedBatch>('encrypted_batches').create((record) => {
      record.kilnId = kilnId;
      record.sourceFilename = sourceFilename;
      record.payloadBase64 = base64Payload;
      record.isSynced = false;
      // created_at is @readonly — WatermelonDB sets it automatically.
    });
  });
}

/** Deletes a single batch record (e.g. after user confirms deletion in the UI). */
export async function deleteEncryptedBatch(id: string): Promise<void> {
  await database.write(async () => {
    const record = await database
      .get<EncryptedBatch>('encrypted_batches')
      .find(id);
    await record.destroyPermanently();
  });
}

/**
 * Deletes all local batches whose source filename is in `filenames`.
 * Used to purge corrupt/un-decryptable batches the backend rejected.
 * Returns the number of records removed.
 */
export async function deleteBatchesByFilenames(filenames: string[]): Promise<number> {
  if (filenames.length === 0) return 0;

  const records = await database
    .get<EncryptedBatch>('encrypted_batches')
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
