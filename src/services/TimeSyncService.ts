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
 * Transforms a raw ESP32 JSON batch payload into a KilnBatch ready for
 * local storage and direct Supabase sync.
 */
export function transformRawBatch(raw: RawEspBatch): KilnBatch {
  // ── Absolute start time ─────────────────────────────────────────────────────
  const batchStartMs = new Date(raw.start_time_utc).getTime();
  if (isNaN(batchStartMs)) {
    throw new Error(
      `[TimeSyncService] Invalid start_time_utc in batch payload: "${raw.start_time_utc}"`,
    );
  }

  // Prefer firmware batch_name (e.g. batch_20260708120000); fall back to IST slug.
  const istStartDate = new Date(batchStartMs + IST_OFFSET_MS);
  const p = (n: number) => String(n).padStart(2, '0');
  const generatedName =
    `batch_${istStartDate.getUTCFullYear()}` +
    `${p(istStartDate.getUTCMonth() + 1)}${p(istStartDate.getUTCDate())}` +
    `${p(istStartDate.getUTCHours())}${p(istStartDate.getUTCMinutes())}${p(istStartDate.getUTCSeconds())}`;
  const batchName = raw.batch_name?.trim() || generatedName;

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
