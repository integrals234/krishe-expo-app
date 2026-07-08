import { Model } from '@nozbe/watermelondb';
import { text, field, readonly, date } from '@nozbe/watermelondb/decorators';

/**
 * WatermelonDB model for the `encrypted_batches` table.
 *
 * Property mapping:
 *  @text      — maps to a `string` column, exposed as a plain TS string.
 *  @field     — maps to any column type; used here for `boolean`.
 *  @readonly  — prevents accidental writes to auto-managed columns.
 *  @date      — maps to a `number` (epoch ms) column, exposed as a Date.
 *
 * The `id` column is managed automatically by WatermelonDB (UUID).
 */
export class EncryptedBatch extends Model {
  static table = 'encrypted_batches';

  /** Device name from the KILN_ID BLE characteristic (e.g. "Kiln-ESP32"). */
  @text('kiln_id') kilnId!: string;

  /**
   * The entire .enc binary blob encoded as a Base64 string.
   * Binary layout inside the blob: [12 B IV] + [N B ciphertext] + [16 B tag].
   * The app never inspects this value — it is forwarded as-is to the backend.
   */
  @text('payload_base64') payloadBase64!: string;

  /**
   * Filename on the ESP32 flash (e.g. "batch_3.enc").
   * Acts as a dedup key: a new download is skipped if this name is already
   * present in the table.
   */
  @text('source_filename') sourceFilename!: string;

  /**
   * False until the record is successfully acknowledged by the backend.
   * Shown in the UI as a pending-sync indicator.
   */
  @field('is_synced') isSynced!: boolean;

  /** When the app received this payload (set at creation, never updated). */
  @readonly @date('created_at') createdAt!: Date;
}
