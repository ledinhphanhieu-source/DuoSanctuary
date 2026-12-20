import { describe, expect, it } from 'vitest';
import {
  compareSemver,
  isNewerRelease,
  parseGithubReleasePayload,
  parseVersionManifest,
} from '../src/updater/githubUpdater';

describe('GitHub OTA Auto-Updater', () => {
  it('compares semantic versions accurately including v prefix', () => {
    expect(compareSemver('1.2.0', '1.1.9')).toBe(1);
    expect(compareSemver('v1.2.0', '1.2.0')).toBe(0);
    expect(compareSemver('1.2.0', '1.3.0')).toBe(-1);
    expect(compareSemver('2.0', '1.99.99')).toBe(1);
  });

  it('parses version.json manifest and evaluates versionCode on Android', () => {
    const manifest = parseVersionManifest({
      version: 'v1.2.0',
      versionCode: 2,
      publishedAt: '2026-12-20T12:00:00Z',
      apkUrl: 'https://github.com/ledinhphanhieu-source/DuoSanctuary/releases/download/v1.2.0/DuoSanctuary.apk',
      apkSize: 3015000,
      sha256: 'A'.repeat(64),
      changelog: 'Tự động cập nhật OTA qua GitHub',
    });
    expect(manifest).not.toBeNull();
    expect(manifest?.version).toBe('1.2.0');
    expect(manifest?.sha256).toBe('a'.repeat(64));

    if (manifest) {
      expect(isNewerRelease(manifest, '1.1.0', 1, true)).toBe(true);
      expect(isNewerRelease(manifest, '1.2.0', 1, true)).toBe(true);
      expect(isNewerRelease(manifest, '1.2.0', 2, true)).toBe(false);
      expect(isNewerRelease(manifest, '1.2.0', 2, false)).toBe(false);
      expect(isNewerRelease(manifest, '1.1.0', 1, false)).toBe(true);
    }
  });

  it('parses GitHub Releases API fallback payload with SHA-256 and versionCode', () => {
    const sha = 'b'.repeat(64);
    const parsed = parseGithubReleasePayload({
      tag_name: 'v1.3.0',
      published_at: '2026-12-21T00:00:00Z',
      html_url: 'https://github.com/ledinhphanhieu-source/DuoSanctuary/releases/tag/v1.3.0',
      body: `Fix audio routing\n\n- **versionCode**: \`3\`\n- **SHA-256**: \`${sha}\``,
      assets: [
        { name: 'version.json', browser_download_url: 'https://example.com/version.json', size: 300 },
        {
          name: 'DuoSanctuary.apk',
          browser_download_url: 'https://github.com/ledinhphanhieu-source/DuoSanctuary/releases/download/v1.3.0/DuoSanctuary.apk',
          size: 3100000,
        },
      ],
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.version).toBe('1.3.0');
    expect(parsed?.versionCode).toBe(3);
    expect(parsed?.sha256).toBe(sha);
    expect(parsed?.changelog).toBe('Fix audio routing');
  });
});
