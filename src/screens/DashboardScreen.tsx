import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ScrollView,
  ActivityIndicator,
  StatusBar,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import { bleService } from '../services/BleManagerService';
import { useKilnStore } from '../store/useKilnStore';
import { FlashFileInfo } from '../types/kiln';
import { queueEncryptedBatch, bytesToBase64 } from '../watermelon/batchService';
import { MIN_ENCRYPTED_BLOB_BYTES } from '../utils/base64';
import type { RootStackParamList } from '../../App';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Formats a byte count into a compact human-readable string. */
function formatFileSize(bytes: number): string {
  if (bytes === 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

// ─── Types ────────────────────────────────────────────────────────────────────

type DashboardScreenProps = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Dashboard'>;
};

// ─── Storage Gauge ────────────────────────────────────────────────────────────

function StorageGauge({
  usedBytes,
  totalBytes,
}: {
  usedBytes: number;
  totalBytes: number;
}): React.ReactElement {
  const pct = totalBytes > 0 ? Math.min((usedBytes / totalBytes) * 100, 100) : 0;
  const fillColor = pct > 80 ? COLORS.error : pct > 55 ? COLORS.warning : COLORS.success;
  const usedMB = (usedBytes / (1024 * 1024)).toFixed(2);
  const totalMB = (totalBytes / (1024 * 1024)).toFixed(2);

  return (
    <View style={styles.gaugeCard}>
      <View style={styles.gaugeHeader}>
        <Text style={styles.gaugeTitle}>Flash Storage</Text>
        <Text style={[styles.gaugePct, { color: fillColor }]}>{pct.toFixed(1)}%</Text>
      </View>

      {/* Progress track */}
      <View style={styles.gaugeTrack}>
        <View style={[styles.gaugeFill, { width: `${pct}%` as `${number}%`, backgroundColor: fillColor }]} />
      </View>

      <View style={styles.gaugeFooter}>
        <Text style={styles.gaugeLabel}>
          Used: <Text style={styles.gaugeValue}>{usedMB} MB</Text>
        </Text>
        <Text style={styles.gaugeLabel}>
          Total: <Text style={styles.gaugeValue}>{totalMB} MB</Text>
        </Text>
      </View>
    </View>
  );
}

// ─── Download Progress ────────────────────────────────────────────────────────

function DownloadProgressCard({
  status,
  downloadedBytes,
  totalBytes,
  detail,
}: {
  status: string;
  downloadedBytes: number;
  totalBytes: number;
  detail?: string;
}): React.ReactElement {
  const pct =
    totalBytes > 0 ? Math.min((downloadedBytes / totalBytes) * 100, 100) : -1;

  const downloadingLabel = detail
    ? `Downloading ${detail}…`
    : totalBytes > 0
    ? `Downloading… ${pct.toFixed(0)}%`
    : 'Downloading…';

  const statusLabel: Record<string, string> = {
    syncing_time: 'Checking sensor files…',
    downloading: downloadingLabel,
    processing: 'Processing data…',
    saving: 'Saving locally…',
    complete: 'Download complete!',
    error: 'Download failed',
  };

  return (
    <View style={styles.progressCard}>
      <ActivityIndicator
        size="small"
        color={COLORS.primary}
        animating={status !== 'complete' && status !== 'error'}
        style={{ marginRight: 12 }}
      />
      <Text style={styles.progressLabel}>{statusLabel[status] ?? status}</Text>
      {totalBytes > 0 && (
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${pct}%` as `${number}%` }]} />
        </View>
      )}
    </View>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function DashboardScreen({
  navigation,
}: DashboardScreenProps): React.ReactElement {
  const {
    connectedDevice,
    kilnId,
    storageInfo,
    downloadStatus,
    downloadedBytes,
    totalBytes,
    setStorageInfo,
    setDownloadStatus,
    setDownloadProgress,
    resetDownload,
    resetOnDisconnect,
  } = useKilnStore();

  const [isClearingStorage, setIsClearingStorage] = useState(false);
  const [isRefreshingStorage, setIsRefreshingStorage] = useState(false);
  const [isListingFiles, setIsListingFiles] = useState(false);
  const [espFileList, setEspFileList] = useState<FlashFileInfo[]>([]);
  // Fine-grained label shown inside the download progress card ("Batch 2 / 3")
  const [downloadStatusDetail, setDownloadStatusDetail] = useState('');

  // ── Load storage info on mount ────────────────────────────────────────────

  const refreshStorageInfo = useCallback(async () => {
    if (!connectedDevice) return;
    setIsRefreshingStorage(true);
    try {
      const info = await bleService.readStorageInfo(connectedDevice);
      setStorageInfo(info);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      Alert.alert('Storage Read Error', msg);
    } finally {
      setIsRefreshingStorage(false);
    }
  }, [connectedDevice, setStorageInfo]);

  useEffect(() => {
    refreshStorageInfo();
  }, [refreshStorageInfo]);

  // ── Download Data (blind transport) ──────────────────────────────────────
  //
  // The app is a pure courier: it receives AES-256-GCM encrypted binary blobs
  // from the ESP32, converts them to Base64, and stores them in WatermelonDB.
  // No decryption, no JSON parsing, no server-side data is needed on-device.
  //
  // Flow:
  //  1. LIST all .enc files on flash.
  //  2. For each file: GET → receive binary blob → Base64 encode →
  //     queueEncryptedBatch() (idempotent — skips duplicates automatically).

  const handleDownload = useCallback(async () => {
    if (!connectedDevice) return;
    if (downloadStatus !== 'idle' && downloadStatus !== 'error') return;

    try {
      // ── LIST files on flash ───────────────────────────────────────────
      setDownloadStatus('syncing_time');
      const espFiles = await bleService.listFiles(connectedDevice);
      const completedFiles = espFiles.filter(
        (f) => /^batch_(?:\d{14}|\d+)\.enc$/.test(f.filename) && !f.isActive,
      );

      if (completedFiles.length === 0) {
        resetDownload();
        Alert.alert(
          'Nothing to Download',
          'The sensor has no completed recordings in flash memory.',
        );
        return;
      }

      // ── Download every .enc file and queue it ─────────────────────────
      setDownloadStatus('downloading');
      let savedCount = 0;

      for (let i = 0; i < completedFiles.length; i++) {
        const { filename, sizeBytes: expectedSize } = completedFiles[i];
        setDownloadStatusDetail(`${i + 1} / ${completedFiles.length}`);

        try {
          // ▼ react-native-ble-plx notification accumulation completes here.
          //   rawBytes is the full .enc binary: [12B IV] + [cipher] + [16B tag].
          const rawBytes = await bleService.downloadFile(
            connectedDevice,
            filename,
            (rx, total) => setDownloadProgress(rx, total),
          );

          if (rawBytes.length < MIN_ENCRYPTED_BLOB_BYTES) {
            console.warn(
              `[DL] ${filename}: payload too small (${rawBytes.length}B). Skipping corrupt download.`,
            );
            setDownloadStatus('downloading');
            continue;
          }

          if (expectedSize > 0 && rawBytes.length !== expectedSize) {
            console.warn(
              `[DL] ${filename}: size mismatch — flash=${expectedSize}B, received=${rawBytes.length}B. Skipping corrupt download.`,
            );
            setDownloadStatus('downloading');
            continue;
          }

          // The ESP32 sends a plain-JSON empty sentinel (starts with '{' = 0x7B)
          // only when the requested file does not exist. A real .enc payload
          // starts with a random IV byte that may legitimately be 0x7B, so only
          // treat 0x7B as a sentinel when we could NOT size-verify against flash
          // (a genuine .enc that matched expectedSize above is never the sentinel).
          if (rawBytes.length === 0 || (expectedSize <= 0 && rawBytes[0] === 0x7b)) {
            console.info(`[DL] ${filename}: empty sentinel received – skipped.`);
            setDownloadStatus('downloading');
            continue;
          }

          setDownloadStatus('saving');

          // ▼ THIS IS THE INTEGRATION POINT ─────────────────────────────────
          // Convert raw binary to Base64 and persist to WatermelonDB.
          // queueEncryptedBatch() is idempotent on `filename` — safe to retry.
          const base64Payload = bytesToBase64(rawBytes);
          const queued = await queueEncryptedBatch(kilnId ?? 'unknown', filename, base64Payload);
          // ──────────────────────────────────────────────────────────────────

          if (queued) savedCount++;
          setDownloadStatus('downloading');

        } catch (fileErr) {
          const msg = fileErr instanceof Error ? fileErr.message : 'Unknown error';
          console.warn(`[DL] Error downloading ${filename}: ${msg}`);
          setDownloadStatus('downloading');
        }
      }

      setDownloadStatusDetail('');
      setDownloadStatus('complete');
      await refreshStorageInfo();
      setTimeout(() => {
        resetDownload();
        setDownloadStatusDetail('');
      }, 3_000);

      if (savedCount === 0) {
        Alert.alert(
          'Already Up to Date',
          'All recordings from this sensor are already saved on your device.',
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      setDownloadStatus('error');
      setDownloadStatusDetail('');
      Alert.alert('Download Error', msg);
    }
  }, [
    connectedDevice,
    kilnId,
    downloadStatus,
    setDownloadStatus,
    setDownloadProgress,
    resetDownload,
    refreshStorageInfo,
  ]);

  // ── List Flash Files ──────────────────────────────────────────────────────

  const handleListFiles = useCallback(async () => {
    if (!connectedDevice) return;
    setIsListingFiles(true);
    try {
      // Writes "LIST" to FILE_CMD_CHAR_UUID; resolves with comma-separated names.
      const files = await bleService.listFiles(connectedDevice);
      setEspFileList(files);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      Alert.alert('List Files Failed', msg);
    } finally {
      setIsListingFiles(false);
    }
  }, [connectedDevice]);

  // ── Clear Flash Storage ───────────────────────────────────────────────────

  const handleClearStorage = useCallback(() => {
    Alert.alert(
      'Clear Flash Storage',
      'This will permanently delete all closed batch recordings from the sensor\'s flash memory. Any in-progress recording session will NOT be affected.\n\nThis action cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear Storage',
          style: 'destructive',
          onPress: async () => {
            if (!connectedDevice) return;
            setIsClearingStorage(true);
            try {
              // Writes "CLEAR" to FILE_CMD_CHAR_UUID; resolves only on "WIPE_SUCCESS".
              await bleService.clearFiles(connectedDevice);
              setEspFileList([]); // mirror: completed files gone (active may remain)
              await refreshStorageInfo();
              Alert.alert('Flash Cleared', 'WIPE_SUCCESS received. Flash memory is empty.');
            } catch (err) {
              const msg = err instanceof Error ? err.message : 'Unknown error';
              Alert.alert('Clear Failed', msg);
            } finally {
              setIsClearingStorage(false);
            }
          },
        },
      ],
    );
  }, [connectedDevice, refreshStorageInfo]);

  // ── Disconnect ────────────────────────────────────────────────────────────

  const handleDisconnect = useCallback(async () => {
    if (!connectedDevice) return;
    try {
      await bleService.disconnect(connectedDevice.id);
    } catch {
      // Ignore — still clean up local state
    } finally {
      resetOnDisconnect();
      navigation.navigate('Scanner');
    }
  }, [connectedDevice, resetOnDisconnect, navigation]);

  // ── Guard: no device ──────────────────────────────────────────────────────

  if (!connectedDevice) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.noDeviceContainer}>
          <Text style={styles.noDeviceIcon}>🔌</Text>
          <Text style={styles.noDeviceTitle}>No Device Connected</Text>
          <TouchableOpacity
            style={styles.goScanBtn}
            onPress={() => navigation.navigate('Scanner')}
          >
            <Text style={styles.goScanBtnText}>Go to Scanner</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const isDownloadActive =
    downloadStatus !== 'idle' && downloadStatus !== 'error' && downloadStatus !== 'complete';

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" backgroundColor={COLORS.background} />
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>

        {/* ── Header ──────────────────────────────────────────────────── */}
        <View style={styles.header}>
          <View>
            <Text style={styles.headerTitle}>{kilnId ?? 'Connected Kiln'}</Text>
            <View style={styles.connectedBadge}>
              <View style={styles.connectedDot} />
              <Text style={styles.connectedLabel}>Connected</Text>
            </View>
          </View>
          <TouchableOpacity style={styles.disconnectBtn} onPress={handleDisconnect} activeOpacity={0.8}>
            <Text style={styles.disconnectBtnText}>Disconnect</Text>
          </TouchableOpacity>
        </View>

        {/* ── Storage Gauge ────────────────────────────────────────── */}
        {isRefreshingStorage ? (
          <View style={styles.storageLoading}>
            <ActivityIndicator color={COLORS.primary} />
            <Text style={styles.storageLoadingText}>Reading storage…</Text>
          </View>
        ) : storageInfo ? (
          <StorageGauge usedBytes={storageInfo.usedBytes} totalBytes={storageInfo.totalBytes} />
        ) : null}

        {/* ── Download Progress ─────────────────────────────────────── */}
        {downloadStatus !== 'idle' && (
          <DownloadProgressCard
            status={downloadStatus}
            downloadedBytes={downloadedBytes}
            totalBytes={totalBytes}
            detail={downloadStatusDetail}
          />
        )}

        {/* ── Actions ──────────────────────────────────────────────── */}
        <View style={styles.actionsSection}>
          <Text style={styles.sectionTitle}>Actions</Text>

          {/* Download */}
          <TouchableOpacity
            style={[styles.actionCard, isDownloadActive && styles.actionCardDisabled]}
            onPress={handleDownload}
            activeOpacity={0.8}
            disabled={isDownloadActive}
          >
            <View style={styles.actionIconWrapper}>
              <Text style={styles.actionIcon}>⬇</Text>
            </View>
            <View style={styles.actionText}>
              <Text style={styles.actionTitle}>Download Data</Text>
              <Text style={styles.actionSubtitle}>
                Stream and save all recorded batch data from the sensor's flash memory to this device.
              </Text>
            </View>
            {isDownloadActive && (
              <ActivityIndicator size="small" color={COLORS.primary} />
            )}
          </TouchableOpacity>

          {/* List Flash Files */}
          <TouchableOpacity
            style={[styles.actionCard, isListingFiles && styles.actionCardDisabled]}
            onPress={handleListFiles}
            activeOpacity={0.8}
            disabled={isListingFiles || isDownloadActive}
          >
            <View style={[styles.actionIconWrapper, styles.actionIconWrapperNeutral]}>
              <Text style={styles.actionIcon}>📋</Text>
            </View>
            <View style={styles.actionText}>
              <Text style={styles.actionTitle}>List Flash Files</Text>
              <Text style={styles.actionSubtitle}>
                Queries the sensor for all batch files currently stored in flash memory.
              </Text>
            </View>
            {isListingFiles && (
              <ActivityIndicator size="small" color={COLORS.textSecondary} />
            )}
          </TouchableOpacity>

          {/* Clear Storage */}
          <TouchableOpacity
            style={[styles.actionCard, isClearingStorage && styles.actionCardDisabled]}
            onPress={handleClearStorage}
            activeOpacity={0.8}
            disabled={isClearingStorage || isDownloadActive}
          >
            <View style={[styles.actionIconWrapper, styles.actionIconWrapperDanger]}>
              <Text style={styles.actionIcon}>🗑</Text>
            </View>
            <View style={styles.actionText}>
              <Text style={[styles.actionTitle, styles.actionTitleDanger]}>Clear Storage</Text>
              <Text style={styles.actionSubtitle}>
                Deletes all closed batch recordings from the sensor. Leaves any active recording intact.
              </Text>
            </View>
            {isClearingStorage && (
              <ActivityIndicator size="small" color={COLORS.error} />
            )}
          </TouchableOpacity>

          {/* Refresh */}
          <TouchableOpacity
            style={[styles.actionCard, isRefreshingStorage && styles.actionCardDisabled]}
            onPress={refreshStorageInfo}
            activeOpacity={0.8}
            disabled={isRefreshingStorage}
          >
            <View style={[styles.actionIconWrapper, styles.actionIconWrapperNeutral]}>
              <Text style={styles.actionIcon}>↻</Text>
            </View>
            <View style={styles.actionText}>
              <Text style={styles.actionTitle}>Refresh Storage Info</Text>
              <Text style={styles.actionSubtitle}>
                Re-reads flash usage directly from the sensor hardware.
              </Text>
            </View>
          </TouchableOpacity>
        </View>

        {/* ── Flash File List ───────────────────────────────────────── */}
        {espFileList.length > 0 && (
          <View style={styles.fileListSection}>
            <Text style={styles.sectionTitle}>
              Flash Files ({espFileList.length})
            </Text>
            {espFileList.map((file, index) => (
              <View key={index} style={[styles.fileItem, index === espFileList.length - 1 && styles.fileItemLast]}>
                <Text style={styles.fileItemIndex}>{index + 1}</Text>
                <Text style={styles.fileItemName} numberOfLines={1}>{file.filename}</Text>
                <Text style={styles.fileItemSize}>{formatFileSize(file.sizeBytes)}</Text>
                {file.isActive && (
                  <View style={styles.recordingBadge}>
                    <View style={styles.recordingDot} />
                    <Text style={styles.recordingBadgeText}>REC</Text>
                  </View>
                )}
              </View>
            ))}
          </View>
        )}

        {/* ── Saved Batches Shortcut ────────────────────────────────── */}
        <TouchableOpacity
          style={styles.savedBatchesLink}
          onPress={() => navigation.navigate('SavedBatches')}
          activeOpacity={0.8}
        >
          <Text style={styles.savedBatchesLinkText}>View Saved Batches →</Text>
        </TouchableOpacity>

      </ScrollView>
    </SafeAreaView>
  );
}

// ─── Design Tokens ────────────────────────────────────────────────────────────

const COLORS = {
  background: '#0F172A',
  card: '#1E293B',
  border: '#334155',
  primary: '#3B82F6',
  success: '#10B981',
  warning: '#F59E0B',
  error: '#EF4444',
  textPrimary: '#F8FAFC',
  textSecondary: '#94A3B8',
  textMuted: '#64748B',
};

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  scrollContent: {
    paddingHorizontal: 20,
    paddingBottom: 40,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingTop: Platform.OS === 'android' ? 16 : 12,
    paddingBottom: 20,
  },
  headerTitle: {
    fontSize: 24,
    fontWeight: '700',
    color: COLORS.textPrimary,
    letterSpacing: -0.5,
  },
  connectedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 4,
    gap: 6,
  },
  connectedDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: COLORS.success,
  },
  connectedLabel: {
    fontSize: 12,
    color: COLORS.success,
    fontWeight: '600',
  },
  disconnectBtn: {
    borderWidth: 1,
    borderColor: COLORS.error,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  disconnectBtnText: {
    color: COLORS.error,
    fontSize: 13,
    fontWeight: '600',
  },
  storageLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 16,
  },
  storageLoadingText: {
    color: COLORS.textMuted,
    fontSize: 14,
  },
  gaugeCard: {
    backgroundColor: COLORS.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 20,
    marginBottom: 16,
  },
  gaugeHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  gaugeTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  gaugePct: {
    fontSize: 28,
    fontWeight: '800',
  },
  gaugeTrack: {
    height: 10,
    backgroundColor: COLORS.border,
    borderRadius: 5,
    overflow: 'hidden',
    marginBottom: 12,
  },
  gaugeFill: {
    height: '100%',
    borderRadius: 5,
  },
  gaugeFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  gaugeLabel: {
    fontSize: 13,
    color: COLORS.textMuted,
  },
  gaugeValue: {
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  progressCard: {
    backgroundColor: COLORS.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.primary,
    padding: 16,
    marginBottom: 16,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 4,
  },
  progressLabel: {
    fontSize: 14,
    color: COLORS.textPrimary,
    fontWeight: '600',
    flex: 1,
  },
  progressTrack: {
    height: 4,
    backgroundColor: COLORS.border,
    borderRadius: 2,
    overflow: 'hidden',
    width: '100%',
    marginTop: 10,
  },
  progressFill: {
    height: '100%',
    backgroundColor: COLORS.primary,
    borderRadius: 2,
  },
  actionsSection: {
    marginBottom: 24,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 12,
  },
  actionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 10,
    gap: 14,
  },
  actionCardDisabled: {
    opacity: 0.5,
  },
  actionIconWrapper: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: 'rgba(59,130,246,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionIconWrapperDanger: {
    backgroundColor: 'rgba(239,68,68,0.12)',
  },
  actionIconWrapperNeutral: {
    backgroundColor: 'rgba(100,116,139,0.2)',
  },
  actionIcon: {
    fontSize: 20,
  },
  actionText: {
    flex: 1,
  },
  actionTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginBottom: 3,
  },
  actionTitleDanger: {
    color: COLORS.error,
  },
  actionSubtitle: {
    fontSize: 12,
    color: COLORS.textMuted,
    lineHeight: 17,
  },
  fileListSection: {
    backgroundColor: COLORS.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 16,
  },
  fileItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: 10,
  },
  fileItemLast: {
    borderBottomWidth: 0,
  },
  fileItemIndex: {
    fontSize: 12,
    color: COLORS.textMuted,
    width: 18,
    textAlign: 'right',
  },
  fileItemName: {
    fontSize: 13,
    color: COLORS.textSecondary,
    fontFamily: Platform.OS === 'android' ? 'monospace' : 'Courier New',
    flex: 1,
  },
  fileItemSize: {
    fontSize: 11,
    color: COLORS.textMuted,
    fontFamily: Platform.OS === 'android' ? 'monospace' : 'Courier New',
    minWidth: 54,
    textAlign: 'right',
  },
  recordingBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(239,68,68,0.15)',
    borderWidth: 1,
    borderColor: 'rgba(239,68,68,0.4)',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    gap: 4,
  },
  recordingDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.error,
  },
  recordingBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: COLORS.error,
    letterSpacing: 0.5,
  },
  savedBatchesLink: {
    alignItems: 'center',
    paddingVertical: 14,
  },
  savedBatchesLinkText: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: '600',
  },
  noDeviceContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  noDeviceIcon: {
    fontSize: 52,
    marginBottom: 16,
  },
  noDeviceTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: COLORS.textSecondary,
    marginBottom: 24,
  },
  goScanBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    paddingHorizontal: 28,
    paddingVertical: 14,
  },
  goScanBtnText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
  },
});
