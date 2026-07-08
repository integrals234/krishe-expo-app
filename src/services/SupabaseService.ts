import 'react-native-url-polyfill/auto';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { Alert } from 'react-native';
import Constants from 'expo-constants';

import { KilnBatch } from '../types/kiln';

// ─── Client Initialisation ───────────────────────────────────────────────────

const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, string>;

/**
 * Supabase credentials are read from app.json `extra` at build time.
 * For CI / EAS builds, override via EXPO_PUBLIC_SUPABASE_URL and
 * EXPO_PUBLIC_SUPABASE_ANON_KEY environment variables.
 */
const SUPABASE_URL: string =
  process.env['EXPO_PUBLIC_SUPABASE_URL'] ?? extra['supabaseUrl'] ?? '';

const SUPABASE_ANON_KEY: string =
  process.env['EXPO_PUBLIC_SUPABASE_ANON_KEY'] ?? extra['supabaseAnonKey'] ?? '';

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.warn(
    '[SupabaseService] Missing credentials. Set EXPO_PUBLIC_SUPABASE_URL and ' +
      'EXPO_PUBLIC_SUPABASE_ANON_KEY environment variables or populate app.json extra fields.',
  );
}

export const supabase: SupabaseClient = createClient(
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  {
    auth: {
      storage: AsyncStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  },
);

// ─── Network Guard ────────────────────────────────────────────────────────────

/**
 * Returns true if the device currently has internet reachability.
 * Shows a non-blocking Alert and returns false when offline — the caller
 * should treat false as "skip sync, try again later".
 */
async function assertNetworkAvailable(): Promise<boolean> {
  const state = await NetInfo.fetch();

  if (!state.isConnected || !state.isInternetReachable) {
    Alert.alert(
      'No Internet',
      'Could not sync to cloud. Please check your connection and try again.',
      [{ text: 'OK' }],
    );
    return false;
  }
  return true;
}

// ─── Row Types (matching the Supabase schema) ─────────────────────────────────

interface KilnBatchRow {
  batch_name: string;
  kiln_id: string;
  latitude: number;
  longitude: number;
  created_at: string;
  duration_seconds: number;
  ended_at: string;
}

interface TemperatureReadingRow {
  batch_id: string;
  time_offset_seconds: number;
  temperature: number;
  recorded_at_ist: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Converts any timestamp string to an ISO 8601 UTC string that PostgreSQL
 * TIMESTAMPTZ accepts.
 *
 * New batches already use ISO 8601+05:30 (e.g. "2026-06-25T17:00:00+05:30").
 * Older locally-cached batches may carry a localized display string such as
 * "25/06/2026, 17:00:00 IST" which Hermes JS / PostgreSQL cannot reliably
 * parse. For those, we fall back to the current time so the sync still
 * proceeds rather than crashing.
 */
function safeToISO(dateStr: string): string {
  const ms = new Date(dateStr).getTime();
  return isNaN(ms) ? new Date().toISOString() : new Date(ms).toISOString();
}

// ─── Sync ─────────────────────────────────────────────────────────────────────

/**
 * Persists a single KilnBatch to Supabase using a two-phase relational insert:
 *
 * Phase 1 — Insert metadata into `kiln_batches`, receive the server-generated UUID.
 * Phase 2 — Bulk-insert all data points into `temperature_readings`, linking them
 *            to the parent UUID via `batch_id`.
 *
 * @throws  An error describing the Supabase failure if either phase fails.
 *          The `isSynced` flag on the local record MUST NOT be flipped unless
 *          this function returns without throwing.
 */
/**
 * Returns true if a batch with the given `batch_name` already exists in the
 * `kiln_batches` table. Used as a pre-flight check before inserting so that
 * re-syncing an already-uploaded batch shows a friendly "already in cloud"
 * message instead of failing with a unique-constraint error.
 *
 * Returns false on any network or Supabase error so that the caller can still
 * attempt the full sync (which will show the proper error if it also fails).
 */
export async function checkBatchSyncedInSupabase(batchName: string): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from('kiln_batches')
      .select('id')
      .eq('batch_name', batchName)
      .limit(1);

    if (error || !data) return false;
    return data.length > 0;
  } catch {
    return false;
  }
}

export async function syncBatchToSupabase(batch: KilnBatch): Promise<void> {
  const networkOk = await assertNetworkAvailable();
  if (!networkOk) {
    throw new Error('OFFLINE');
  }

  // ── Phase 1: Parent row ───────────────────────────────────────────────────

  // Normalise createdAt to ISO-8601 UTC so PostgreSQL TIMESTAMPTZ accepts it.
  // Old locally-cached batches may have a localized string (e.g. "25/06/2026,
  // 17:00:00 IST"); safeToISO handles those gracefully.
  const createdAtISO = safeToISO(batch.createdAt);

  // ended_at = created_at + duration_seconds, expressed as ISO-8601 UTC.
  const endedAt = new Date(
    new Date(createdAtISO).getTime() + batch.durationSeconds * 1000,
  ).toISOString();

  const batchRow: KilnBatchRow = {
    batch_name: batch.batchName,
    kiln_id: batch.kilnId,
    latitude: batch.location.latitude,
    longitude: batch.location.longitude,
    created_at: createdAtISO,
    duration_seconds: batch.durationSeconds,
    ended_at: endedAt,
  };

  const { data: insertedBatch, error: batchError } = await supabase
    .from('kiln_batches')
    .insert(batchRow)
    .select('id')
    .single();

  if (batchError) {
    throw new Error(
      `kiln_batches insert failed: ${batchError.message} (code: ${batchError.code})`,
    );
  }

  const batchId: string = (insertedBatch as { id: string }).id;

  // ── Phase 2: Child rows ───────────────────────────────────────────────────

  const readingRows: TemperatureReadingRow[] = batch.dataPoints.map((point) => ({
    batch_id: batchId,
    time_offset_seconds: point.timeOffsetSeconds,
    temperature: point.temperature,
    // Normalise to ISO-8601 UTC; old batches may carry a localized IST string.
    recorded_at_ist: safeToISO(point.calculatedTimestampIST),
  }));

  // Supabase REST has a default row limit per request (1 000). Chunk the insert
  // in batches of 500 to stay safely under that ceiling regardless of firmware
  // recording duration.
  const CHUNK_SIZE = 500;
  for (let i = 0; i < readingRows.length; i += CHUNK_SIZE) {
    const chunk = readingRows.slice(i, i + CHUNK_SIZE);
    const { error: readingsError } = await supabase
      .from('temperature_readings')
      .insert(chunk);

    if (readingsError) {
      throw new Error(
        `temperature_readings insert failed at offset ${i}: ` +
          `${readingsError.message} (code: ${readingsError.code})`,
      );
    }
  }
}
