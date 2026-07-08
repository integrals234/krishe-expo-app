import { appSchema, tableSchema } from '@nozbe/watermelondb';

/**
 * WatermelonDB schema — version 1.
 *
 * Table: encrypted_batches
 * ─────────────────────────────────────────────────────────────────────────────
 * Each row represents one AES-256-GCM encrypted kiln batch received over BLE.
 * The app never decrypts the payload — it is a blind courier.
 *
 * Column details:
 *  kiln_id         — device name read from the KILN_ID BLE characteristic.
 *  payload_base64  — the raw .enc binary blob (IV + ciphertext + tag) encoded
 *                    as a Base64 string for SQLite text storage.
 *  source_filename — the filename on the ESP32 flash (e.g. "batch_3.enc").
 *                    Used as a deduplication key: if a file with this name is
 *                    already queued, a second download is silently skipped.
 *  is_synced       — set to true after the record is successfully pushed to the
 *                    backend.  Exposed in the UI as a "pending sync" badge.
 *  created_at      — Unix epoch ms when the app received the payload.
 *                    WatermelonDB stores dates as numbers and @date decorators
 *                    present them as JavaScript Date objects.
 */
export const schema = appSchema({
  version: 1,
  tables: [
    tableSchema({
      name: 'encrypted_batches',
      columns: [
        { name: 'kiln_id',         type: 'string',  isIndexed: true  },
        { name: 'payload_base64',  type: 'string'                    },
        { name: 'source_filename', type: 'string',  isIndexed: true  },
        { name: 'is_synced',       type: 'boolean', isIndexed: true  },
        { name: 'created_at',      type: 'number'                    },
      ],
    }),
  ],
});
