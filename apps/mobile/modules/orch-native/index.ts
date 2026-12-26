import { requireNativeModule } from 'expo';

export interface AuthTabResult {
  type: 'success' | 'cancel';
  url?: string;
}

export interface PdfPageDimension {
  width: number;
  height: number;
  aspectRatio: number;
}

export interface PdfInfoResult {
  pageCount: number;
  pages: PdfPageDimension[];
}

export interface AudioChunkEvent {
  pcmBase64: string;
  level: number;
}

export interface OpenThreadEvent {
  threadId: string;
}

export interface FcmTokenEvent {
  token: string;
}

export interface UpdateProgressEvent {
  downloadedBytes: number;
  totalBytes: number;
}

export interface InstallStatusEvent {
  success: boolean;
  error?: string | null;
}

export interface OrchNativeModuleType {
  getInitialThreadId(): string | null;
  getInstalledVersionCode(): number;
  isMeteredNetwork(): boolean;
  canInstallPackages(): boolean;
  openInstallSettings(): boolean;
  openAppNotificationSettings(): boolean;
  setSystemNightMode(mode: 'system' | 'light' | 'dark'): void;
  getFcmToken(): Promise<string | null>;
  openAuthTab(url: string, redirectHost: string, redirectPath: string): Promise<AuthTabResult>;
  startAudioCapture(): Promise<boolean>;
  stopAudioCapture(): boolean;
  getPdfInfo(filePath: string): Promise<PdfInfoResult>;
  renderPdfPage(filePath: string, pageIndex: number, targetWidthPx: number): Promise<string>;
  cleanStaleUpdates(): Promise<void>;
  downloadAndVerifyUpdate(
    apkUrl: string,
    expectedSha256: string,
    expectedSizeBytes: number,
    expectedVersionCode: number,
  ): Promise<string>;
  installUpdateApk(filePath: string): Promise<boolean>;
  addListener<K extends keyof OrchNativeEvents>(
    eventName: K,
    listener: (event: OrchNativeEvents[K]) => void,
  ): { remove(): void };
}

export interface OrchNativeEvents {
  onAudioChunk: AudioChunkEvent;
  onOpenThread: OpenThreadEvent;
  onFcmToken: FcmTokenEvent;
  onUpdateProgress: UpdateProgressEvent;
  onInstallStatus: InstallStatusEvent;
}

export default requireNativeModule<OrchNativeModuleType>('OrchNative');
