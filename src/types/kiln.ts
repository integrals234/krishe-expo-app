// BLE UUID constants — must match firmware exactly
// Must match SERVICE_UUID in firmware exactly (last 4 chars are 914b, not 9100)
export const KILN_SERVICE_UUID = '4fafc201-1fb5-459e-8fcc-c5c9c331914b';
export const KILN_ID_CHAR_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26a8';
export const STORAGE_INFO_CHAR_UUID = 'a3b3d8e6-3f2e-4d7c-b5a1-9e8f7c6d5e4f';
export const COMMAND_CHAR_UUID = 'c6d4f8a2-7b9e-4c3d-a1f2-8e7d6c5b4a3f';
export const FILE_DOWNLOAD_CHAR_UUID = 'd4e5f6a7-b8c9-4d0e-1f2a-3b4c5d6e7f8a';
export const UPTIME_CHAR_UUID = 'e5f6a7b8-c9d0-4e1f-2a3b-4c5d6e7f8a9b';
// Write "LIST" or "CLEAR"; firmware responds via notification on same UUID
export const FILE_CMD_CHAR_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26aa';

// Byte sequence appended by the ESP32 to signal end of streaming
export const BLE_STREAM_EOF = '\x00';

export enum KilnState {
  STANDBY = 0,
  ACTIVE = 1,
  COOLDOWN = 2,
}

export interface TemperatureReading {
  timeOffsetSeconds: number;
  temperature: number;
  calculatedTimestampIST: string;
}

export interface KilnBatch {
  batchName: string;
  kilnId: string;
  location: { latitude: number; longitude: number };
  createdAt: string;
  durationSeconds: number;
  dataPoints: TemperatureReading[];
  isSynced: boolean;
}

export interface ScannedDevice {
  id: string;
  name: string | null;
  rssi: number;
  kilnId: string;
}

export interface StorageInfo {
  usedBytes: number;
  totalBytes: number;
}

/** Parsed entry from the LIST command response. */
export interface FlashFileInfo {
  filename: string;
  sizeBytes: number;
  /** True when this file is the batch currently being written to. */
  isActive: boolean;
}

/**
 * Raw JSON structure decrypted from the .enc file streamed over FILE_DOWNLOAD.
 *
 * The ESP32 embeds all data-provenance fields directly — the phone contributes
 * no sensor data (no GPS, no clock).  In production, start_time_utc will come
 * from an NTP-synced RTC, and lat/lng from an on-board GPS module.
 */
export interface RawEspBatch {
  batch_name: string;
  kiln_id: string;
  uptime_start_seconds: number;
  /** ISO 8601 UTC timestamp when this batch started (from ESP32 clock/mock). */
  start_time_utc: string;
  /** Sensor latitude in decimal degrees (mock: 31.1048°N, real: GPS module). */
  latitude: number;
  /** Sensor longitude in decimal degrees (mock: 77.1734°E, real: GPS module). */
  longitude: number;
  duration_seconds: number;
  data_points: RawDataPoint[];
}

export interface RawDataPoint {
  time_offset_seconds: number;
  temperature: number;
}

export type DownloadStatus = 'idle' | 'syncing_time' | 'downloading' | 'processing' | 'saving' | 'complete' | 'error';
