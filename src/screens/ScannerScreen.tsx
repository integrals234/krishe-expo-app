import React, { useCallback, useEffect, useRef } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  StatusBar,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { BleError } from 'react-native-ble-plx';

import { bleService } from '../services/BleManagerService';
import { useKilnStore } from '../store/useKilnStore';
import { ScannedDevice } from '../types/kiln';
import type { RootStackParamList } from '../../App';

// ─── Types ────────────────────────────────────────────────────────────────────

type ScannerScreenProps = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Scanner'>;
};

// ─── RSSI Signal Strength ─────────────────────────────────────────────────────

function RssiIndicator({ rssi }: { rssi: number }): React.ReactElement {
  const bars = rssi >= -60 ? 4 : rssi >= -75 ? 3 : rssi >= -90 ? 2 : 1;
  return (
    <View style={styles.rssiContainer}>
      {[1, 2, 3, 4].map((level) => (
        <View
          key={level}
          style={[
            styles.rssiBar,
            { height: level * 5 + 4 },
            level <= bars ? styles.rssiBarActive : styles.rssiBarInactive,
          ]}
        />
      ))}
      <Text style={styles.rssiLabel}>{rssi} dBm</Text>
    </View>
  );
}

// ─── Device Row ───────────────────────────────────────────────────────────────

function DeviceRow({
  device,
  isConnected,
  isConnecting,
  onConnectPress,
  onDisconnectPress,
}: {
  device: ScannedDevice;
  isConnected: boolean;
  isConnecting: boolean;
  onConnectPress: (d: ScannedDevice) => void;
  onDisconnectPress: () => void;
}): React.ReactElement {
  return (
    <View style={styles.deviceCard}>
      <View style={styles.deviceInfo}>
        <View style={[styles.statusDot, isConnected && styles.statusDotActive]} />
        <View>
          <Text style={styles.deviceKilnId}>{device.kilnId}</Text>
          <Text style={styles.deviceId} numberOfLines={1}>
            {device.id}
          </Text>
        </View>
      </View>

      <View style={styles.deviceRight}>
        <RssiIndicator rssi={device.rssi} />
        {isConnecting ? (
          <ActivityIndicator size="small" color={COLORS.primary} style={styles.connectBtn} />
        ) : isConnected ? (
          <TouchableOpacity
            style={[styles.connectBtn, styles.disconnectBtn]}
            onPress={onDisconnectPress}
            activeOpacity={0.75}
          >
            <Text style={styles.disconnectBtnText}>Disconnect</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={styles.connectBtn}
            onPress={() => onConnectPress(device)}
            activeOpacity={0.75}
          >
            <Text style={styles.connectBtnText}>Connect</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function ScannerScreen({ navigation }: ScannerScreenProps): React.ReactElement {
  const {
    scannedDevices,
    isScanning,
    connectedDevice,
    setIsScanning,
    addOrUpdateScannedDevice,
    clearScannedDevices,
    setConnectedDevice,
    setKilnId,
    resetOnDisconnect,
  } = useKilnStore();

  const connectingIdRef = useRef<string | null>(null);
  const [connectingId, setConnectingId] = React.useState<string | null>(null);

  // Fix 1: Track the permission result so startScan can gate synchronously.
  const permissionsGrantedRef = useRef<boolean>(false);

  // ── Permissions + BLE power-on ────────────────────────────────────────────

  useEffect(() => {
    bleService
      .requestPermissions()
      .then((granted) => {
        // Fix 1: Persist result – checked again the moment the user taps Scan.
        permissionsGrantedRef.current = granted;
        if (!granted) {
          Alert.alert(
            'Permissions Required',
            'Bluetooth and Location permissions are needed to scan for kiln sensors.',
          );
        }
      })
      .catch(console.error);
  }, []);

  // ── Scan ──────────────────────────────────────────────────────────────────

  const startScan = useCallback(() => {
    // Fix 1: Hard-gate – never attempt a scan without all permissions granted.
    // requestPermissions() runs on mount; this catches the deny-then-tap flow.
    if (!permissionsGrantedRef.current) {
      Alert.alert(
        'Permissions Required',
        'Grant Bluetooth and Location permissions before scanning.',
      );
      return;
    }

    clearScannedDevices();
    setIsScanning(true);

    // startScan is now async (Fix 2 state check runs inside it).
    // Errors surface through the onError callback; no await needed here.
    bleService.startScan(
      (device) => addOrUpdateScannedDevice(device),
      (err) => {
        setIsScanning(false);
        Alert.alert('Scan Error', err.message);
      },
    );

    // Auto-stop after 15 s
    const timer = setTimeout(() => {
      bleService.stopScan();
      setIsScanning(false);
    }, 15_000);

    return () => clearTimeout(timer);
  }, [clearScannedDevices, setIsScanning, addOrUpdateScannedDevice]);

  const stopScan = useCallback(() => {
    bleService.stopScan();
    setIsScanning(false);
  }, [setIsScanning]);

  // ── Connect ───────────────────────────────────────────────────────────────

  const handleConnect = useCallback(
    async (device: ScannedDevice) => {
      if (connectingIdRef.current) return;
      connectingIdRef.current = device.id;
      setConnectingId(device.id);
      stopScan();

      try {
        await bleService.waitForPowerOn();
        const connectedDev = await bleService.connect(
          device.id,
          (err: BleError | null) => {
            // Unexpected disconnection handler
            resetOnDisconnect();
            if (err) {
              Alert.alert('Disconnected', `Lost connection: ${err.message}`);
            }
          },
        );

        const kilnId = await bleService.readKilnId(connectedDev);
        setConnectedDevice(connectedDev);
        setKilnId(kilnId);

        navigation.navigate('Dashboard');
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error';
        Alert.alert('Connection Failed', message);
      } finally {
        connectingIdRef.current = null;
        setConnectingId(null);
      }
    },
    [stopScan, resetOnDisconnect, setConnectedDevice, setKilnId, navigation],
  );

  // ── Disconnect ────────────────────────────────────────────────────────────

  const handleDisconnect = useCallback(async () => {
    if (!connectedDevice) return;
    try {
      await bleService.disconnect(connectedDevice.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      Alert.alert('Disconnect Error', message);
    } finally {
      resetOnDisconnect();
    }
  }, [connectedDevice, resetOnDisconnect]);

  // ── Render ────────────────────────────────────────────────────────────────

  const renderItem = useCallback(
    ({ item }: { item: ScannedDevice }) => (
      <DeviceRow
        device={item}
        isConnected={connectedDevice?.id === item.id}
        isConnecting={connectingId === item.id}
        onConnectPress={handleConnect}
        onDisconnectPress={handleDisconnect}
      />
    ),
    [connectedDevice, connectingId, handleConnect, handleDisconnect],
  );

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" backgroundColor={COLORS.background} />

      {/* ── Header ──────────────────────────────────────────────────────── */}
      <View style={styles.header}>
        <View>
          <Text style={styles.headerTitle}>Kiln Scanner</Text>
          <Text style={styles.headerSubtitle}>
            {isScanning ? 'Searching for sensors…' : `${scannedDevices.length} device(s) found`}
          </Text>
        </View>
        <View style={styles.headerActions}>
          <TouchableOpacity
            style={styles.savedBatchesBtn}
            onPress={() => navigation.navigate('SavedBatches')}
            activeOpacity={0.8}
          >
            <Text style={styles.savedBatchesBtnText}>History</Text>
          </TouchableOpacity>

          {connectedDevice && (
            <TouchableOpacity
              style={styles.dashboardBtn}
              onPress={() => navigation.navigate('Dashboard')}
              activeOpacity={0.8}
            >
              <Text style={styles.dashboardBtnText}>Dashboard</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* ── Scan Button ─────────────────────────────────────────────────── */}
      <TouchableOpacity
        style={[styles.scanButton, isScanning && styles.scanButtonActive]}
        onPress={isScanning ? stopScan : startScan}
        activeOpacity={0.8}
      >
        {isScanning ? (
          <ActivityIndicator size="small" color={COLORS.background} style={{ marginRight: 8 }} />
        ) : null}
        <Text style={styles.scanButtonText}>
          {isScanning ? 'Stop Scanning' : 'Scan for Kilns'}
        </Text>
      </TouchableOpacity>

      {/* ── Device List ─────────────────────────────────────────────────── */}
      <FlatList
        data={scannedDevices}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={styles.emptyIcon}>📡</Text>
            <Text style={styles.emptyTitle}>No Kilns Detected</Text>
            <Text style={styles.emptySubtitle}>
              Ensure the kiln sensor is powered on and within Bluetooth range, then tap "Scan for Kilns".
            </Text>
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
  primaryLight: '#60A5FA',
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
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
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
  headerActions: {
    flexDirection: 'row',
    gap: 8,
  },
  savedBatchesBtn: {
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  savedBatchesBtnText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  dashboardBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  dashboardBtnText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '600',
  },
  scanButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: 20,
    marginBottom: 16,
    paddingVertical: 14,
    borderRadius: 12,
    backgroundColor: COLORS.primary,
  },
  scanButtonActive: {
    backgroundColor: '#2563EB',
  },
  scanButtonText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  listContent: {
    paddingHorizontal: 20,
    paddingBottom: 24,
    flexGrow: 1,
  },
  deviceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 10,
  },
  deviceInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: 12,
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: COLORS.textMuted,
  },
  statusDotActive: {
    backgroundColor: COLORS.success,
  },
  deviceKilnId: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  deviceId: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 2,
    maxWidth: 160,
  },
  deviceRight: {
    alignItems: 'flex-end',
    gap: 8,
  },
  rssiContainer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
  },
  rssiBar: {
    width: 4,
    borderRadius: 2,
  },
  rssiBarActive: {
    backgroundColor: COLORS.success,
  },
  rssiBarInactive: {
    backgroundColor: COLORS.border,
  },
  rssiLabel: {
    fontSize: 10,
    color: COLORS.textMuted,
    marginLeft: 4,
    alignSelf: 'center',
  },
  connectBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 7,
    minWidth: 90,
    alignItems: 'center',
  },
  connectBtnText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '600',
  },
  disconnectBtn: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: COLORS.error,
  },
  disconnectBtnText: {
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
  },
});
