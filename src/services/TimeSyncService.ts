import { RawEspBatch, KilnBatch, TemperatureReading } from '../types/kiln';

// ─── IST Formatting ──────────────────────────────────────────────────────────

// IST = UTC + 05:30 = 19 800 000 ms
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Converts a Unix epoch millisecond value to an ISO 8601 string with the
 * IST timezone offset (+05:30).
 *
 * Output example: "2026-06-25T17:00:00+05:30"
 *
 * This format is accepted by PostgreSQL TIMESTAMPTZ (Supabase) AND is
 * parseable by JavaScript's Date constructor.
 */
export function toISTString(utcMs: number): string {
  const d = new Date(utcMs + IST_OFFSET_MS);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}` +
    `T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}` +
    `+05:30`
  );
}

// ─── Batch Transformation ─────────────────────────────────────────────────────

/**
 * Transforms a raw (decrypted) ESP32 batch payload into a fully time-stamped
 * KilnBatch ready for local storage and Supabase sync.
 *
 * All provenance data (time, location) comes directly from the ESP32 JSON — the
 * phone contributes zero sensor data.  In production, start_time_utc will be an
 * NTP-synced RTC value and lat/lng will come from an on-board GPS module.
 *
 * Timestamp derivation per data point:
 *   absolute_utc_ms = Date.parse(start_time_utc) + time_offset_seconds × 1000
 *
 * Batch name derivation:
 *   batch_YYYYMMDD_HHMMSS  (IST wall-clock, second precision)
 *   Unique across device resets because start_time_utc encodes the epoch of the
 *   mock boot + the uptime offset — no two batches share the same second.
 */
export function transformRawBatch(raw: RawEspBatch): KilnBatch {
  // ── Absolute start time ─────────────────────────────────────────────────────
  const batchStartMs = new Date(raw.start_time_utc).getTime();
  if (isNaN(batchStartMs)) {
    throw new Error(
      `[TimeSyncService] Invalid start_time_utc in batch payload: "${raw.start_time_utc}"`,
    );
  }

  // ── Batch name (IST wall-clock, second precision) ───────────────────────────
  const istStartDate = new Date(batchStartMs + IST_OFFSET_MS);
  const p = (n: number) => String(n).padStart(2, '0');
  const batchName =
    `batch_${istStartDate.getUTCFullYear()}` +
    `${p(istStartDate.getUTCMonth() + 1)}${p(istStartDate.getUTCDate())}` +
    `_${p(istStartDate.getUTCHours())}${p(istStartDate.getUTCMinutes())}${p(istStartDate.getUTCSeconds())}`;

  // ── Data points with absolute IST timestamps ────────────────────────────────
  const dataPoints: TemperatureReading[] = raw.data_points.map((point) => {
    const absoluteUtcMs = batchStartMs + point.time_offset_seconds * 1000;
    return {
      timeOffsetSeconds: point.time_offset_seconds,
      temperature: point.temperature,
      calculatedTimestampIST: toISTString(absoluteUtcMs),
    };
  });

  return {
    batchName,
    kilnId: raw.kiln_id,
    location: { latitude: raw.latitude, longitude: raw.longitude },
    createdAt: toISTString(batchStartMs),
    durationSeconds: raw.duration_seconds,
    dataPoints,
    isSynced: false,
  };
}
