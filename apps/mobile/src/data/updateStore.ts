import { create } from 'zustand';
import { OrchNative } from '../native/OrchNative';

const LATEST_MANIFEST_URL =
  'https://github.com/sameer786ss/orch/releases/download/android-latest/app-latest.json';
const FOREGROUND_COOLDOWN_MS = 30 * 60 * 1000;

export interface AppReleaseManifest {
  versionCode: number;
  versionName: string;
  tag: string;
  abi: string;
  apkUrl: string;
  sha256: string;
  sizeBytes: number;
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'needs_permission'
  | 'installing'
  | 'error';

export interface UpdateState {
  status: UpdateStatus;
  sheetVisible: boolean;
  manifest: AppReleaseManifest | null;
  downloadedPath: string | null;
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  lastCheckedAt: number;
  checkOnForeground(): Promise<void>;
  checkNow(force?: boolean): Promise<void>;
  startDownload(bypassMetered?: boolean): Promise<void>;
  triggerInstall(): Promise<void>;
  openSheet(): void;
  dismissSheet(): void;
  onInstallResult(success: boolean, error?: string | null): void;
}

let updateProgressSub: { remove(): void } | null = null;
let installStatusSub: { remove(): void } | null = null;

export const useUpdateStore = create<UpdateState>((set, get) => ({
  status: 'idle',
  sheetVisible: false,
  manifest: null,
  downloadedPath: null,
  downloadedBytes: 0,
  totalBytes: 0,
  error: null,
  lastCheckedAt: 0,

  async checkOnForeground() {
    const now = Date.now();
    if (now - get().lastCheckedAt < FOREGROUND_COOLDOWN_MS) return;
    await get().checkNow(false);
  },

  async checkNow(force = false) {
    if (get().status === 'checking' || get().status === 'downloading') return;
    set({ status: 'checking', error: null, lastCheckedAt: Date.now() });
    try {
      const res = await fetch(LATEST_MANIFEST_URL, {
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (!res.ok) {
        if (force) {
          set({ status: 'error', error: `Failed to check updates (${res.status})` });
        } else {
          set({ status: 'idle' });
        }
        return;
      }
      const manifest = (await res.json()) as AppReleaseManifest;
      if (!manifest || manifest.abi !== 'arm64-v8a') {
        set({ status: 'idle' });
        return;
      }
      const installedVersionCode = OrchNative.getInstalledVersionCode();
      if (manifest.versionCode > installedVersionCode) {
        set({
          status: 'available',
          manifest,
          sheetVisible: true,
          totalBytes: manifest.sizeBytes || 0,
        });
      } else {
        set({ status: 'idle', manifest: null });
      }
    } catch (err) {
      if (force) {
        set({
          status: 'error',
          error: err instanceof Error ? err.message : 'Update check failed',
        });
      } else {
        set({ status: 'idle' });
      }
    }
  },

  async startDownload(bypassMetered = false) {
    const manifest = get().manifest;
    if (!manifest) return;

    if (!bypassMetered && OrchNative.isMeteredNetwork()) {
      set({
        status: 'error',
        error: 'You are on a metered connection. Tap Retry to download anyway.',
      });
      return;
    }

    updateProgressSub?.remove();
    updateProgressSub = OrchNative.addListener('onUpdateProgress', (ev) => {
      set({
        downloadedBytes: ev.downloadedBytes,
        totalBytes: ev.totalBytes || manifest.sizeBytes,
      });
    });

    set({
      status: 'downloading',
      downloadedBytes: 0,
      totalBytes: manifest.sizeBytes || 0,
      error: null,
    });

    try {
      const filePath = await OrchNative.downloadAndVerifyUpdate(
        manifest.apkUrl,
        manifest.sha256,
        manifest.sizeBytes || 0,
      );
      updateProgressSub?.remove();
      updateProgressSub = null;
      set({ downloadedPath: filePath, status: 'ready' });
      await get().triggerInstall();
    } catch (err) {
      updateProgressSub?.remove();
      updateProgressSub = null;
      set({
        status: 'error',
        error: err instanceof Error ? err.message : 'Download failed',
      });
    }
  },

  async triggerInstall() {
    const filePath = get().downloadedPath;
    if (!filePath) return;

    if (!OrchNative.canInstallPackages()) {
      set({ status: 'needs_permission' });
      OrchNative.openInstallSettings();
      return;
    }

    installStatusSub?.remove();
    installStatusSub = OrchNative.addListener('onInstallStatus', (ev) => {
      get().onInstallResult(ev.success, ev.error);
    });

    set({ status: 'installing', error: null });
    try {
      await OrchNative.installUpdateApk(filePath);
    } catch (err) {
      set({
        status: 'error',
        error: err instanceof Error ? err.message : 'Install failed',
      });
    }
  },

  onInstallResult(success, error) {
    installStatusSub?.remove();
    installStatusSub = null;
    if (success) {
      set({ status: 'idle', sheetVisible: false });
    } else {
      set({ status: 'error', error: error || 'Install failed' });
    }
  },

  openSheet() {
    set({ sheetVisible: true });
  },

  dismissSheet() {
    if (get().status === 'downloading' || get().status === 'installing') return;
    set({ sheetVisible: false });
  },
}));
