import { create } from 'zustand';
import { Device } from 'react-native-ble-plx';
import {
  ScannedDevice,
  StorageInfo,
  DownloadStatus,
} from '../types/kiln';

// ─── State Shape ──────────────────────────────────────────────────────────────

interface KilnState {
  // ── BLE connection ────────────────────────────────────────────────────────
  connectedDevice: Device | null;
  kilnId: string | null;
  storageInfo: StorageInfo | null;

  // ── Scanner ───────────────────────────────────────────────────────────────
  scannedDevices: ScannedDevice[];
  isScanning: boolean;

  // ── Download progress ──────────────────────────────────────────────────────
  downloadStatus: DownloadStatus;
  downloadedBytes: number;
  totalBytes: number;
}

// ─── Actions ─────────────────────────────────────────────────────────────────

interface KilnActions {
  // BLE
  setConnectedDevice: (device: Device | null) => void;
  setKilnId: (id: string | null) => void;
  setStorageInfo: (info: StorageInfo | null) => void;

  // Scanner
  setIsScanning: (scanning: boolean) => void;
  addOrUpdateScannedDevice: (device: ScannedDevice) => void;
  clearScannedDevices: () => void;

  // Download
  setDownloadStatus: (status: DownloadStatus) => void;
  setDownloadProgress: (downloaded: number, total: number) => void;
  resetDownload: () => void;

  // Full reset on disconnect
  resetOnDisconnect: () => void;
}

// ─── Store ────────────────────────────────────────────────────────────────────

export const useKilnStore = create<KilnState & KilnActions>((set) => ({
  // ── Initial State ──────────────────────────────────────────────────────────
  connectedDevice: null,
  kilnId: null,
  storageInfo: null,

  scannedDevices: [],
  isScanning: false,

  downloadStatus: 'idle',
  downloadedBytes: 0,
  totalBytes: -1,

  // ── BLE ────────────────────────────────────────────────────────────────────
  setConnectedDevice: (device) => set({ connectedDevice: device }),
  setKilnId: (id) => set({ kilnId: id }),
  setStorageInfo: (info) => set({ storageInfo: info }),

  // ── Scanner ────────────────────────────────────────────────────────────────
  setIsScanning: (scanning) => set({ isScanning: scanning }),

  addOrUpdateScannedDevice: (device) =>
    set((state) => {
      const existing = state.scannedDevices.findIndex((d) => d.id === device.id);
      if (existing >= 0) {
        const updated = [...state.scannedDevices];
        updated[existing] = device;
        return { scannedDevices: updated };
      }
      return { scannedDevices: [...state.scannedDevices, device] };
    }),

  clearScannedDevices: () => set({ scannedDevices: [] }),

  // ── Download ───────────────────────────────────────────────────────────────
  setDownloadStatus: (status) => set({ downloadStatus: status }),

  setDownloadProgress: (downloaded, total) =>
    set({ downloadedBytes: downloaded, totalBytes: total }),

  resetDownload: () =>
    set({ downloadStatus: 'idle', downloadedBytes: 0, totalBytes: -1 }),

  // ── Disconnect Reset ───────────────────────────────────────────────────────
  resetOnDisconnect: () =>
    set({
      connectedDevice: null,
      kilnId: null,
      storageInfo: null,
      downloadStatus: 'idle',
      downloadedBytes: 0,
      totalBytes: -1,
    }),
}));
