import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_VERSION,
  APP_VERSION_CODE,
  GITHUB_OWNER,
  GITHUB_REPO,
  GITHUB_REPO_URL,
} from '../src/config/appMeta.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const EXPECTED_EMAIL = '361946704+ledinhphanhieu-source@users.noreply.github.com';

function readGithubToken(): string {
  const output = execFileSync('git', ['credential', 'fill'], {
    input: 'protocol=https\nhost=github.com\n\n',
    encoding: 'utf8',
  });
  const line = output
    .split(/\r?\n/)
    .find((entry) => entry.startsWith('password='));
  if (!line) {
    throw new Error('Không tìm thấy GitHub token trong Git Credential Manager.');
  }
  return line.slice('password='.length).trim();
}

function runGit(args: string[]): string {
  return execFileSync('git', args, {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

async function ghRequest<T>(
  token: string,
  url: string,
  init: RequestInit = {}
): Promise<{ status: number; data: T }> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  headers.set('Accept', 'application/vnd.github+json');
  headers.set('User-Agent', 'DuoSanctuary-Publisher');
  headers.set('X-GitHub-Api-Version', '2022-11-28');

  const response = await fetch(url, { ...init, headers });
  const text = await response.text();
  const data = text ? (JSON.parse(text) as T) : ({} as T);
  return { status: response.status, data };
}

function sha256File(filePath: string): { sha256: string; size: number } {
  const buf = fs.readFileSync(filePath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { sha256, size: buf.byteLength };
}

async function uploadReleaseAsset(
  token: string,
  uploadUrlTemplate: string,
  filePath: string,
  assetName: string,
  contentType: string
): Promise<void> {
  const baseUpload = uploadUrlTemplate.replace(/\{[^}]*\}/g, '');
  const url = `${baseUpload}?name=${encodeURIComponent(assetName)}`;
  const body = fs.readFileSync(filePath);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'DuoSanctuary-Publisher',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': contentType,
    },
    body,
  });
  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Upload asset ${assetName} thất bại (HTTP ${response.status}): ${errText}`);
  }
}

async function main(): Promise<void> {
  const changelog =
    process.argv.slice(2).join(' ').trim() ||
    'Bổ sung tự động cập nhật OTA qua GitHub (kiểm chứng SHA-256), gửi peer-bye đồng bộ khi rời phòng, tối ưu giao diện mobile & gọi Video HD.';

  const token = readGithubToken();

  // Hard identity guard: never publish under any account other than ledinhphanhieu-source.
  const userResp = await ghRequest<{ login?: string; id?: number }>(
    token,
    'https://api.github.com/user'
  );
  if (userResp.status !== 200 || userResp.data.login !== GITHUB_OWNER) {
    throw new Error(
      `Từ chối publish: tài khoản GitHub hiện tại là "${userResp.data.login}", không phải "${GITHUB_OWNER}"!`
    );
  }
  console.log(`[1/6] Đã xác thực đúng tài khoản chính: ${userResp.data.login}`);

  // Build signed release APK if requested or missing.
  const apkPath = path.join(ROOT_DIR, 'DuoSanctuary.apk');
  const skipBuild = process.env.SKIP_APK_BUILD === '1' && fs.existsSync(apkPath);
  if (!skipBuild) {
    console.log('[2/6] Đang build lại DuoSanctuary.apk có ký số...');
    execFileSync('cmd', ['/c', 'build-apk.cmd'], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
    });
  } else {
    console.log('[2/6] Dùng DuoSanctuary.apk hiện có (SKIP_APK_BUILD=1).');
  }

  const { sha256, size } = sha256File(apkPath);
  const tag = `v${APP_VERSION}`;
  const versionManifest = {
    version: APP_VERSION,
    versionCode: APP_VERSION_CODE,
    publishedAt: new Date().toISOString(),
    apkUrl: `${GITHUB_REPO_URL}/releases/download/${tag}/DuoSanctuary.apk`,
    apkSize: size,
    sha256,
    changelog,
    releasePageUrl: `${GITHUB_REPO_URL}/releases/tag/${tag}`,
  };
  const manifestPath = path.join(ROOT_DIR, 'version.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(versionManifest, null, 2)}\n`, 'utf8');
  console.log(`[3/6] Đã ghi version.json (${tag}, build ${APP_VERSION_CODE}, SHA-256=${sha256.slice(0, 12)}...)`);

  // Ensure GitHub repository exists.
  const repoCheck = await ghRequest<{ full_name?: string }>(
    token,
    `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}`
  );
  if (repoCheck.status === 404) {
    console.log(`[4/6] Đang tạo repository public ${GITHUB_OWNER}/${GITHUB_REPO}...`);
    const created = await ghRequest<{ full_name?: string }>(
      token,
      'https://api.github.com/user/repos',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: GITHUB_REPO,
          description:
            'Duo Sanctuary — Private 2-person E2EE messenger, HD video call, unlimited P2P file sharing, and GitHub OTA auto-update Android app.',
          private: false,
          auto_init: false,
        }),
      }
    );
    if (created.status < 200 || created.status >= 300) {
      throw new Error(`Tạo repo thất bại (HTTP ${created.status}): ${JSON.stringify(created.data)}`);
    }
  } else if (repoCheck.status !== 200) {
    throw new Error(`Kiểm tra repo thất bại (HTTP ${repoCheck.status})`);
  } else {
    console.log(`[4/6] Repository ${GITHUB_OWNER}/${GITHUB_REPO} đã sẵn sàng.`);
  }

  // Initialize git repo, lock author locally, commit, tag, and push.
  if (!fs.existsSync(path.join(ROOT_DIR, '.git'))) {
    runGit(['init', '-b', 'main']);
  }
  runGit(['config', 'user.name', GITHUB_OWNER]);
  runGit(['config', 'user.email', EXPECTED_EMAIL]);

  const remotes = runGit(['remote']);
  if (remotes.split(/\r?\n/).includes('origin')) {
    runGit(['remote', 'set-url', 'origin', `${GITHUB_REPO_URL}.git`]);
  } else {
    runGit(['remote', 'add', 'origin', `${GITHUB_REPO_URL}.git`]);
  }

  runGit(['add', '-A']);
  const status = runGit(['status', '--porcelain']);
  if (status.length > 0) {
    runGit(['commit', '-m', `Release ${tag}: Duo Sanctuary with GitHub OTA auto-updater`]);
  }
  try {
    runGit(['tag', '-f', tag]);
  } catch {
    // ignore
  }

  console.log('[5/6] Đang đẩy mã nguồn & tag lên GitHub...');
  execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: ROOT_DIR, stdio: 'inherit' });
  execFileSync('git', ['push', '-f', 'origin', tag], { cwd: ROOT_DIR, stdio: 'inherit' });

  // Create or replace GitHub Release assets.
  console.log(`[6/6] Đang tạo/cập nhật GitHub Release ${tag} và tải DuoSanctuary.apk...`);
  const existingRel = await ghRequest<{
    id?: number;
    upload_url?: string;
    assets?: Array<{ id: number; name: string }>;
  }>(token, `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/tags/${tag}`);

  let uploadUrl = '';
  if (existingRel.status === 200 && existingRel.data.id && existingRel.data.upload_url) {
    uploadUrl = existingRel.data.upload_url;
    await ghRequest(
      token,
      `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/${existingRel.data.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `Duo Sanctuary ${tag}`,
          body: `${changelog}\n\n- **versionCode**: \`${APP_VERSION_CODE}\`\n- **SHA-256**: \`${sha256}\`\n- **Size**: \`${size} bytes\``,
        }),
      }
    );
    for (const asset of existingRel.data.assets ?? []) {
      if (asset.name === 'DuoSanctuary.apk' || asset.name === 'version.json') {
        await ghRequest(
          token,
          `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/assets/${asset.id}`,
          { method: 'DELETE' }
        );
      }
    }
  } else {
    const createdRel = await ghRequest<{ upload_url?: string }>(
      token,
      `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tag_name: tag,
          target_commitish: 'main',
          name: `Duo Sanctuary ${tag}`,
          body: `${changelog}\n\n- **versionCode**: \`${APP_VERSION_CODE}\`\n- **SHA-256**: \`${sha256}\`\n- **Size**: \`${size} bytes\``,
          draft: false,
          prerelease: false,
        }),
      }
    );
    if (createdRel.status < 200 || createdRel.status >= 300 || !createdRel.data.upload_url) {
      throw new Error(
        `Tạo release thất bại (HTTP ${createdRel.status}): ${JSON.stringify(createdRel.data)}`
      );
    }
    uploadUrl = createdRel.data.upload_url;
  }

  await uploadReleaseAsset(
    token,
    uploadUrl,
    apkPath,
    'DuoSanctuary.apk',
    'application/vnd.android.package-archive'
  );
  await uploadReleaseAsset(
    token,
    uploadUrl,
    manifestPath,
    'version.json',
    'application/json'
  );

  console.log('');
  console.log('==============================================================');
  console.log(`  [SUCCESS] Đã phát hành Duo Sanctuary ${tag}!`);
  console.log(`  Repo:     ${GITHUB_REPO_URL}`);
  console.log(`  Release:  ${GITHUB_REPO_URL}/releases/tag/${tag}`);
  console.log(`  APK URL:  ${versionManifest.apkUrl}`);
  console.log(`  SHA-256:  ${sha256}`);
  console.log('==============================================================');
}

main().catch((err) => {
  console.error('Publish failed:', err);
  process.exit(1);
});
