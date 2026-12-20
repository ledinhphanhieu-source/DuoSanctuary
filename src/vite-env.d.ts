/// <reference types="vite/client" />

interface DuoNativeBridge {
  saveToDownloads?: (base64Data: string, fileName: string, mimeType: string) => boolean;
  requestMediaPermissions?: () => void;
  isAndroidApp?: () => boolean;
  getAppVersionCode?: () => number;
  getAppVersionName?: () => string;
  canInstallPackages?: () => boolean;
  startOtaUpdate?: (apkUrl: string, expectedSha256: string) => void;
}

interface DuoOtaProgressNativeEvent {
  status: 'downloading' | 'verifying' | 'installing' | 'permission' | 'error';
  progress: number;
  message: string;
}

interface Window {
  DuoNative?: DuoNativeBridge;
  __onDuoOtaProgress?: (event: DuoOtaProgressNativeEvent) => void;
}
