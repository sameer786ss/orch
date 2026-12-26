import { create } from 'zustand';
import { OrchNative } from '../native/OrchNative';

const LATEST_MANIFEST_URL =
  'https://github.com/sameer786ss/orch/releases/download/android-latest/app-latest.json';
const FOREGROUND_COOLDOWN_MS = 30 * 60 * 1000;
const SHA256_RE = /^[0-9a-fA-F]{64}$/;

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
  dismissedVersionCode: number;
  checkOnForeground(): Promise<void>;
  checkNow(force?: boolean): Promise<void>;
  startDownload(bypassMetered?: boolean): Promise<void>;
  triggerInstall(): Promise<void>;
  retry(): Promise<void>;
  openSheet(): void;
  dismissSheet(): void;
  onInstallResult(success: boolean, error?: string | null): void;
}

let updateProgressSub: { remove(): void } | null = null;
let installStatusSub: { remove(): void } | null = null;
let cleanedStaleOnce = false;

export const useUpdateStore = create<UpdateState>((set, get) => ({
  status: 'idle',
  sheetVisible: false,
  manifest: null,
  downloadedPath: null,
  downloadedBytes: 0,
  totalBytes: 0,
  error: null,
  lastCheckedAt: 0,
  dismissedVersionCode: 0,

  async checkOnForeground() {
    if (!cleanedStaleOnce) {
      cleanedStaleOnce = true;
      void OrchNative.cleanStaleUpdates().catch(() => {});
    }

    if (get().status === 'needs_permission' && get().downloadedPath) {
      if (OrchNative.canInstallPackages()) {
        set({ status: 'ready', sheetVisible: true });
      }
    }

    const now = Date.now();
    if (now - get().lastCheckedAt < FOREGROUND_COOLDOWN_MS) return;
    await get().checkNow(false);
  },

  async checkNow(force = false) {
    const curStatus = get().status;
    if (curStatus === 'checking' || curStatus === 'downloading' || curStatus === 'installing') {
      return;
    }
    set({ status: 'checking', error: null, lastCheckedAt: Date.now() });
    try {
      const res = await fetch(LATEST_MANIFEST_URL, {
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (!res.ok) {
        if (force) {
          set({ status: 'error', error: `Failed to check updates (${res.status})` });
        } else {
          set({ status: get().manifest ? 'available' : 'idle' });
        }
        return;
      }
      const manifest = (await res.json()) as AppReleaseManifest;
      if (
        !manifest ||
        manifest.abi !== 'arm64-v8a' ||
        !Number.isFinite(manifest.versionCode) ||
        manifest.versionCode <= 0 ||
        !manifest.apkUrl ||
        !SHA256_RE.test(manifest.sha256?.trim() ?? '')
      ) {
        set({ status: 'idle', manifest: null });
        return;
      }
      const installedVersionCode = OrchNative.getInstalledVersionCode();
      if (manifest.versionCode > installedVersionCode) {
        const shouldShowSheet =
          force || manifest.versionCode > get().dismissedVersionCode;
        set({
          status: 'available',
          manifest,
          sheetVisible: shouldShowSheet ? true : get().sheetVisible,
          totalBytes: manifest.sizeBytes || 0,
        });
      } else {
        set({ status: 'idle', manifest: null, downloadedPath: null });
      }
    } catch (err) {
      if (force) {
        set({
          status: 'error',
          error: err instanceof Error ? err.message : 'Update check failed',
        });
      } else {
        set({ status: get().manifest ? 'available' : 'idle' });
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
        manifest.versionCode,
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
        downloadedPath: null,
        error: err instanceof Error ? err.message : 'Download failed',
      });
    }
  },

  async triggerInstall() {
    const filePath = get().downloadedPath;
    if (!filePath) return;

    if (!OrchNative.canInstallPackages()) {
      set({ status: 'needs_permission', error: null });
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
      installStatusSub?.remove();
      installStatusSub = null;
      set({
        status: 'error',
        error: err instanceof Error ? err.message : 'Install failed',
      });
    }
  },

  async retry() {
    if (get().downloadedPath) {
      await get().triggerInstall();
    } else {
      await get().startDownload(true);
    }
  },

  onInstallResult(success, error) {
    installStatusSub?.remove();
    installStatusSub = null;
    if (success) {
      set({ status: 'idle', sheetVisible: false, manifest: null, downloadedPath: null });
    } else {
      set({ status: 'error', error: error || 'Install failed' });
    }
  },

  openSheet() {
    set({ sheetVisible: true });
  },

  dismissSheet() {
    const st = get().status;
    if (st === 'downloading' || st === 'installing') return;
    set((s) => ({
      sheetVisible: false,
      dismissedVersionCode: s.manifest?.versionCode ?? s.dismissedVersionCode,
    }));
  },
}));
