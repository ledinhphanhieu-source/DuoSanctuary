import {
  APP_VERSION,
  APP_VERSION_CODE,
  GITHUB_LATEST_RELEASE_API,
  GITHUB_RELEASE_PAGE_URL,
  VERSION_MANIFEST_URL,
} from '../config/appMeta';

const AUTO_UPDATE_STORAGE_KEY = 'duo-sanctuary:auto-update-v1';

export interface ReleaseManifest {
  version: string;
  versionCode: number;
  publishedAt: string;
  apkUrl: string;
  apkSize?: number;
  sha256?: string;
  changelog: string;
  releasePageUrl?: string;
}

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  currentVersionCode: number;
  latest: ReleaseManifest | null;
  error?: string;
}

export interface OtaProgressEvent {
  status: 'idle' | 'downloading' | 'verifying' | 'installing' | 'permission' | 'error';
  progress: number;
  message: string;
}

export function compareSemver(a: string, b: string): number {
  const parse = (value: string): number[] =>
    value
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((part) => {
        const parsed = Number.parseInt(part, 10);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
      });

  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function getInstalledAppVersion(): {
  version: string;
  versionCode: number;
  isAndroid: boolean;
} {
  const native = typeof window !== 'undefined' ? window.DuoNative : undefined;
  const isAndroid = Boolean(native?.isAndroidApp?.());
  const nativeName = native?.getAppVersionName?.();
  const nativeCode = native?.getAppVersionCode?.();

  return {
    version: nativeName && nativeName.trim().length > 0 ? nativeName.trim() : APP_VERSION,
    versionCode:
      typeof nativeCode === 'number' && Number.isFinite(nativeCode) && nativeCode > 0
        ? nativeCode
        : APP_VERSION_CODE,
    isAndroid,
  };
}

export function isAutoUpdateEnabled(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_UPDATE_STORAGE_KEY);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

export function setAutoUpdateEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_UPDATE_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota errors.
  }
}

export function parseVersionManifest(data: unknown): ReleaseManifest | null {
  if (typeof data !== 'object' || data === null) {
    return null;
  }
  const obj = data as Record<string, unknown>;
  if (typeof obj.version !== 'string' || typeof obj.apkUrl !== 'string') {
    return null;
  }
  const version = obj.version.trim().replace(/^v/i, '');
  const versionCode =
    typeof obj.versionCode === 'number' && Number.isFinite(obj.versionCode)
      ? obj.versionCode
      : 0;
  return {
    version,
    versionCode,
    publishedAt: typeof obj.publishedAt === 'string' ? obj.publishedAt : '',
    apkUrl: obj.apkUrl.trim(),
    apkSize: typeof obj.apkSize === 'number' && Number.isFinite(obj.apkSize) ? obj.apkSize : undefined,
    sha256: typeof obj.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(obj.sha256.trim())
      ? obj.sha256.trim().toLowerCase()
      : undefined,
    changelog:
      typeof obj.changelog === 'string' && obj.changelog.trim().length > 0
        ? obj.changelog.trim()
        : 'Cải thiện hiệu năng và độ ổn định.',
    releasePageUrl:
      typeof obj.releasePageUrl === 'string' ? obj.releasePageUrl : GITHUB_RELEASE_PAGE_URL,
  };
}

interface GithubReleaseAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

interface GithubReleaseApiPayload {
  tag_name?: string;
  published_at?: string;
  body?: string;
  html_url?: string;
  assets?: GithubReleaseAsset[];
}

export function parseGithubReleasePayload(data: unknown): ReleaseManifest | null {
  if (typeof data !== 'object' || data === null) {
    return null;
  }
  const release = data as GithubReleaseApiPayload;
  if (typeof release.tag_name !== 'string') {
    return null;
  }
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const apkAsset = assets.find(
    (asset) =>
      typeof asset.name === 'string' &&
      asset.name.toLowerCase().endsWith('.apk') &&
      typeof asset.browser_download_url === 'string'
  );
  if (!apkAsset || !apkAsset.browser_download_url) {
    return null;
  }

  const body = typeof release.body === 'string' ? release.body : '';
  const shaMatch = body.match(/SHA-?256[\s:*`]+([a-f0-9]{64})/i);
  const codeMatch = body.match(/versionCode[\s:*`]+(\d+)/i);

  return {
    version: release.tag_name.trim().replace(/^v/i, ''),
    versionCode: codeMatch ? Number.parseInt(codeMatch[1], 10) : 0,
    publishedAt: typeof release.published_at === 'string' ? release.published_at : '',
    apkUrl: apkAsset.browser_download_url,
    apkSize: typeof apkAsset.size === 'number' ? apkAsset.size : undefined,
    sha256: shaMatch ? shaMatch[1].toLowerCase() : undefined,
    changelog: body.trim().split('\n')[0]?.replace(/^#+\s*/, '') || 'Bản phát hành mới trên GitHub.',
    releasePageUrl: typeof release.html_url === 'string' ? release.html_url : GITHUB_RELEASE_PAGE_URL,
  };
}

export function isNewerRelease(
  latest: ReleaseManifest,
  currentVersion: string,
  currentVersionCode: number,
  isAndroid: boolean
): boolean {
  if (isAndroid && latest.versionCode > 0 && latest.versionCode > currentVersionCode) {
    return true;
  }
  return compareSemver(latest.version, currentVersion) > 0;
}

export async function checkForGithubUpdate(): Promise<UpdateCheckResult> {
  const installed = getInstalledAppVersion();

  try {
    const manifestResp = await fetch(`${VERSION_MANIFEST_URL}?t=${Date.now()}`, {
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    if (manifestResp.ok) {
      const json: unknown = await manifestResp.json();
      const latest = parseVersionManifest(json);
      if (latest) {
        return {
          hasUpdate: isNewerRelease(
            latest,
            installed.version,
            installed.versionCode,
            installed.isAndroid
          ),
          currentVersion: installed.version,
          currentVersionCode: installed.versionCode,
          latest,
        };
      }
    }
  } catch {
    // Fallback to GitHub Releases API below.
  }

  try {
    const apiResp = await fetch(GITHUB_LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    if (apiResp.ok) {
      const json: unknown = await apiResp.json();
      const latest = parseGithubReleasePayload(json);
      if (latest) {
        return {
          hasUpdate: isNewerRelease(
            latest,
            installed.version,
            installed.versionCode,
            installed.isAndroid
          ),
          currentVersion: installed.version,
          currentVersionCode: installed.versionCode,
          latest,
        };
      }
    }
    return {
      hasUpdate: false,
      currentVersion: installed.version,
      currentVersionCode: installed.versionCode,
      latest: null,
      error: `Không tìm thấy bản phát hành (HTTP ${apiResp.status}).`,
    };
  } catch {
    return {
      hasUpdate: false,
      currentVersion: installed.version,
      currentVersionCode: installed.versionCode,
      latest: null,
      error: 'Không kết nối được GitHub để kiểm tra cập nhật.',
    };
  }
}

export async function applyWebUpdate(): Promise<void> {
  if ('caches' in window) {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith('duo-sanctuary-shell-'))
        .map((key) => caches.delete(key))
    );
  }
  if ('serviceWorker' in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((reg) => reg.update()));
  }
  window.location.reload();
}
