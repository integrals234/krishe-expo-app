import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ActivityIndicator,
  StatusBar,
  Platform,
  RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import { deleteLocalBatch, deleteBatchesByFilenames } from '../watermelon/batchService';
import { fetchAllBatches, syncToSupabase } from '../watermelon/sync';
import { LocalKilnBatch } from '../watermelon/models/LocalKilnBatch';
import type { RootStackParamList } from '../../App';

// ─── Types ────────────────────────────────────────────────────────────────────

type SavedBatchesScreenProps = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'SavedBatches'>;
};

// ─── Sync Status Badge ────────────────────────────────────────────────────────

function SyncBadge({ isSynced }: { isSynced: boolean }): React.ReactElement {
  return (
    <View style={[styles.badge, isSynced ? styles.badgeSynced : styles.badgeUnsynced]}>
      <Text style={[styles.badgeText, isSynced ? styles.badgeTextSynced : styles.badgeTextUnsynced]}>
        {isSynced ? '✓ Synced' : '⚠ Unsynced'}
      </Text>
    </View>
  );
}

// ─── Batch Card ───────────────────────────────────────────────────────────────

function BatchCard({
  batch,
  index,
  isSyncing,
  isSyncAllRunning,
  onSync,
  onDelete,
}: {
  batch: LocalKilnBatch;
  index: number;
  isSyncing: boolean;
  isSyncAllRunning: boolean;
  onSync: (batch: LocalKilnBatch) => void;
  onDelete: (batch: LocalKilnBatch) => void;
}): React.ReactElement {
  const receivedAt = batch.receivedAt.toLocaleString();
  const pointCount = (() => {
    try {
      return JSON.parse(batch.dataPointsJson).length;
    } catch {
      return 0;
    }
  })();

  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <View style={styles.batchNumberBadge}>
          <Text style={styles.batchNumber}>#{index + 1}</Text>
        </View>
        <View style={styles.cardMeta}>
          <Text style={styles.batchName} numberOfLines={1}>
            {batch.batchName}
          </Text>
          <Text style={styles.kilnId}>{batch.kilnId}</Text>
        </View>
        <SyncBadge isSynced={batch.isSynced} />
      </View>

      <View style={styles.cardBody}>
        <View style={styles.metaRow}>
          <MetaItem label="Received" value={receivedAt} />
          <MetaItem label="Readings" value={`${pointCount} points`} />
          <MetaItem label="Duration" value={`${batch.durationSeconds}s`} />
        </View>
        <Text style={styles.sourceFile} numberOfLines={1}>
          {batch.sourceFilename}
        </Text>
      </View>

      <View style={styles.cardActions}>
        {!batch.isSynced && (
          <TouchableOpacity
            style={[
              styles.actionBtn,
              styles.syncBtn,
              (isSyncing || isSyncAllRunning) && styles.actionBtnDisabled,
            ]}
            onPress={() => onSync(batch)}
            disabled={isSyncing || isSyncAllRunning}
            activeOpacity={0.8}
          >
            {isSyncing ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Text style={styles.syncBtnText}>Sync to Cloud</Text>
            )}
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={[
            styles.actionBtn,
            styles.deleteBtn,
            (isSyncing || isSyncAllRunning) && styles.actionBtnDisabled,
          ]}
          onPress={() => onDelete(batch)}
          disabled={isSyncing || isSyncAllRunning}
          activeOpacity={0.8}
        >
          <Text style={styles.deleteBtnText}>Delete</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

function MetaItem({ label, value }: { label: string; value: string }): React.ReactElement {
  return (
    <View style={styles.metaItem}>
      <Text style={styles.metaLabel}>{label}</Text>
      <Text style={styles.metaValue} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function SavedBatchesScreen({
  navigation,
}: SavedBatchesScreenProps): React.ReactElement {
  const [batches, setBatches] = useState<LocalKilnBatch[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSyncingAll, setIsSyncingAll] = useState(false);
  const [syncingBatchId, setSyncingBatchId] = useState<string | null>(null);

  const loadBatches = useCallback(async () => {
    try {
      const records = await fetchAllBatches();
      setBatches(records);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Storage read error';
      Alert.alert('Load Error', msg);
    }
  }, []);

  useEffect(() => {
    loadBatches();
  }, [loadBatches]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await loadBatches();
    setIsRefreshing(false);
  }, [loadBatches]);

  const promptDeleteFailed = useCallback(
    (filenames: string[]) => {
      Alert.alert(
        'Upload Failed',
        `${filenames.length} batch(es) could not be uploaded to Supabase:\n\n` +
          `${filenames.join('\n')}\n\n` +
          'Check your internet connection and Supabase credentials, then retry. ' +
          'You can delete failed batches here if needed.',
        [
          { text: 'Keep', style: 'cancel' },
          {
            text: 'Delete Failed',
            style: 'destructive',
            onPress: async () => {
              try {
                const removed = await deleteBatchesByFilenames(filenames);
                await loadBatches();
                Alert.alert('Cleaned Up', `Removed ${removed} batch(es).`);
              } catch (err) {
                const msg = err instanceof Error ? err.message : 'Delete failed';
                Alert.alert('Delete Error', msg);
              }
            },
          },
        ],
      );
    },
    [loadBatches],
  );

  const runSync = useCallback(async () => {
    const result = await syncToSupabase();
    await loadBatches();

    if (result.pushed === 0 && (result.failedFilenames?.length ?? 0) === 0) {
      if (result.error) Alert.alert('Sync Failed', result.error);
      return false;
    }

    if (result.failedFilenames?.length) {
      promptDeleteFailed(result.failedFilenames);
    }

    return result.pushed > 0 || (result.skipped ?? 0) > 0;
  }, [loadBatches, promptDeleteFailed]);

  const handleSync = useCallback(
    async (batch: LocalKilnBatch) => {
      if (syncingBatchId || isSyncingAll) return;
      setSyncingBatchId(batch.id);

      try {
        await runSync();
      } finally {
        setSyncingBatchId(null);
      }
    },
    [syncingBatchId, isSyncingAll, runSync],
  );

  const handleSyncAll = useCallback(async () => {
    if (isSyncingAll || syncingBatchId) return;

    const unsynced = batches.filter((b) => !b.isSynced);
    if (unsynced.length === 0) return;

    setIsSyncingAll(true);

    try {
      const ok = await runSync();
      if (ok) {
        Alert.alert('Sync Complete', 'Batches were uploaded to Supabase.');
      }
    } finally {
      setIsSyncingAll(false);
    }
  }, [isSyncingAll, syncingBatchId, batches, runSync]);

  const handleDelete = useCallback(
    (batch: LocalKilnBatch) => {
      Alert.alert(
        'Delete Batch',
        `Remove "${batch.batchName}" from this device?\n\n${
          batch.isSynced
            ? 'This batch has been synced to the cloud and is safe to delete locally.'
            : 'Warning: this batch has NOT been synced. Cloud data will NOT be affected.'
        }`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: async () => {
              try {
                await deleteLocalBatch(batch.id);
                await loadBatches();
              } catch (err) {
                const msg = err instanceof Error ? err.message : 'Delete failed';
                Alert.alert('Delete Error', msg);
              }
            },
          },
        ],
      );
    },
    [loadBatches],
  );

  const unsyncedCount = batches.filter((b) => !b.isSynced).length;

  const renderItem = useCallback(
    ({ item, index }: { item: LocalKilnBatch; index: number }) => (
      <BatchCard
        batch={item}
        index={index}
        isSyncing={syncingBatchId === item.id}
        isSyncAllRunning={isSyncingAll}
        onSync={handleSync}
        onDelete={handleDelete}
      />
    ),
    [syncingBatchId, isSyncingAll, handleSync, handleDelete],
  );

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" backgroundColor={COLORS.background} />

      <View style={styles.header}>
        <View>
          <Text style={styles.headerTitle}>Saved Batches</Text>
          <Text style={styles.headerSubtitle}>
            {batches.length} total · {unsyncedCount} unsynced
          </Text>
        </View>
        {unsyncedCount > 0 && (
          <TouchableOpacity
            style={[styles.syncAllBtn, (isSyncingAll || !!syncingBatchId) && styles.syncAllBtnBusy]}
            onPress={handleSyncAll}
            disabled={isSyncingAll || !!syncingBatchId}
            activeOpacity={0.8}
          >
            {isSyncingAll ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Text style={styles.syncAllBtnText}>↑ Sync All</Text>
            )}
          </TouchableOpacity>
        )}
      </View>

      {isSyncingAll ? (
        <View style={styles.progressBanner}>
          <ActivityIndicator size="small" color={COLORS.primary} />
          <Text style={styles.progressBannerText}>Syncing batches to Supabase…</Text>
        </View>
      ) : unsyncedCount > 0 ? (
        <View style={styles.warningBanner}>
          <Text style={styles.warningIcon}>⚠</Text>
          <Text style={styles.warningText}>
            {unsyncedCount} batch{unsyncedCount > 1 ? 'es have' : ' has'} not been uploaded to the cloud yet.
          </Text>
        </View>
      ) : null}

      <FlatList
        data={batches}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        contentContainerStyle={styles.listContent}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={handleRefresh}
            tintColor={COLORS.primary}
            colors={[COLORS.primary]}
          />
        }
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={styles.emptyIcon}>📋</Text>
            <Text style={styles.emptyTitle}>No Saved Batches</Text>
            <Text style={styles.emptySubtitle}>
              Connect to a kiln and download its JSON batch files to see records here.
            </Text>
            <TouchableOpacity
              style={styles.goConnectBtn}
              onPress={() => navigation.navigate('Scanner')}
              activeOpacity={0.8}
            >
              <Text style={styles.goConnectBtnText}>Connect to Kiln</Text>
            </TouchableOpacity>
          </View>
        }
      />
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
  successBg: 'rgba(16,185,129,0.12)',
  warning: '#F59E0B',
  warningBg: 'rgba(245,158,11,0.12)',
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
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: Platform.OS === 'android' ? 16 : 12,
    paddingBottom: 16,
  },
  headerTitle: {
    fontSize: 24,
    fontWeight: '700',
    color: COLORS.textPrimary,
    letterSpacing: -0.5,
  },
  headerSubtitle: {
    fontSize: 13,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  syncAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.primary,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 9,
    minWidth: 96,
    minHeight: 38,
  },
  syncAllBtnBusy: {
    opacity: 0.6,
  },
  syncAllBtnText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  progressBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(59,130,246,0.12)',
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: 'rgba(59,130,246,0.3)',
    paddingHorizontal: 20,
    paddingVertical: 10,
    gap: 10,
    marginBottom: 8,
  },
  progressBannerText: {
    flex: 1,
    fontSize: 13,
    color: COLORS.primary,
    fontWeight: '600',
  },
  warningBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.warningBg,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: 'rgba(245,158,11,0.3)',
    paddingHorizontal: 20,
    paddingVertical: 10,
    gap: 10,
    marginBottom: 8,
  },
  warningIcon: {
    fontSize: 16,
  },
  warningText: {
    flex: 1,
    fontSize: 13,
    color: COLORS.warning,
    fontWeight: '500',
  },
  listContent: {
    paddingHorizontal: 20,
    paddingBottom: 32,
    flexGrow: 1,
  },
  card: {
    backgroundColor: COLORS.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 14,
    overflow: 'hidden',
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    paddingBottom: 12,
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  batchNumberBadge: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: 'rgba(59,130,246,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  batchNumber: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.primary,
  },
  cardMeta: {
    flex: 1,
  },
  batchName: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  kilnId: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 1,
  },
  badge: {
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  badgeSynced: {
    backgroundColor: COLORS.successBg,
    borderWidth: 1,
    borderColor: 'rgba(16,185,129,0.4)',
  },
  badgeUnsynced: {
    backgroundColor: COLORS.warningBg,
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.4)',
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  badgeTextSynced: {
    color: COLORS.success,
  },
  badgeTextUnsynced: {
    color: COLORS.warning,
  },
  cardBody: {
    padding: 16,
    gap: 10,
  },
  metaRow: {
    flexDirection: 'row',
    gap: 16,
  },
  metaItem: {
    flex: 1,
  },
  metaLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: 2,
  },
  metaValue: {
    fontSize: 13,
    color: COLORS.textSecondary,
    fontWeight: '500',
  },
  sourceFile: {
    fontSize: 11,
    color: COLORS.textMuted,
    fontFamily: Platform.OS === 'android' ? 'monospace' : 'Courier New',
  },
  cardActions: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    padding: 12,
    gap: 10,
  },
  actionBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 40,
  },
  actionBtnDisabled: {
    opacity: 0.5,
  },
  syncBtn: {
    backgroundColor: COLORS.primary,
  },
  syncBtnText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  deleteBtn: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: COLORS.error,
  },
  deleteBtnText: {
    color: COLORS.error,
    fontSize: 13,
    fontWeight: '600',
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 80,
    paddingHorizontal: 32,
  },
  emptyIcon: {
    fontSize: 48,
    marginBottom: 16,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.textSecondary,
    marginBottom: 8,
  },
  emptySubtitle: {
    fontSize: 14,
    color: COLORS.textMuted,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 24,
  },
  goConnectBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    paddingHorizontal: 28,
    paddingVertical: 12,
  },
  goConnectBtnText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
});
