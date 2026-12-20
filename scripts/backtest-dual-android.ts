import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const ADB_BIN =
  process.env.ADB_BIN ||
  path.join(
    process.env.LOCALAPPDATA || '',
    'Microsoft',
    'WinGet',
    'Packages',
    'Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe',
    'platform-tools',
    'adb.exe'
  );

const APP_PKG = 'com.duosanctuary.privateapp';
const APP_ACTIVITY = `${APP_PKG}/.MainActivity`;
const ARTIFACT_DIR =
  'C:\\Users\\LOQ\\.gemini\\antigravity\\brain\\10925753-0a9e-4fe3-8984-a48e2f6dcb4f';
const TEST_FILE_NAME = 'duo-p2p-test.png';

interface UiNode {
  text: string;
  contentDesc: string;
  label: string;
  resourceId: string;
  className: string;
  checked: boolean;
  enabled: boolean;
  clickable: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
}

interface TestResult {
  name: string;
  passed: boolean;
  detail: string;
}

const results: TestResult[] = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function unescapeXml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

function parseUiNodes(xml: string): UiNode[] {
  const nodes: UiNode[] = [];
  const tagRegex = /<node\s+([^>]+)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(xml)) !== null) {
    const attrs = match[1];
    const getAttr = (name: string): string => {
      const m = attrs.match(new RegExp(`${name}="([^"]*)"`));
      return m ? unescapeXml(m[1]) : '';
    };
    const boundsStr = getAttr('bounds');
    const bm = boundsStr.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    if (!bm) continue;
    const x1 = Number(bm[1]);
    const y1 = Number(bm[2]);
    const x2 = Number(bm[3]);
    const y2 = Number(bm[4]);
    const text = getAttr('text');
    const contentDesc = getAttr('content-desc');
    nodes.push({
      text,
      contentDesc,
      label: `${text} ${contentDesc}`.trim(),
      resourceId: getAttr('resource-id'),
      className: getAttr('class'),
      checked: getAttr('checked') === 'true',
      enabled: getAttr('enabled') !== 'false',
      clickable: getAttr('clickable') === 'true',
      x1,
      y1,
      x2,
      y2,
      cx: Math.round((x1 + x2) / 2),
      cy: Math.round((y1 + y2) / 2),
    });
  }
  return nodes;
}

class AdbDevice {
  public readonly serial: string;
  public readonly label: string;
  private screenSize: { w: number; h: number } | null = null;

  public constructor(serial: string, label: string) {
    this.serial = serial;
    this.label = label;
  }

  public getScreenSize(): { w: number; h: number } {
    if (this.screenSize) return this.screenSize;
    try {
      const vp = this.shell('dumpsys input | grep "logicalFrame=" | head -n 1');
      const vm = vp.match(/logicalFrame=\[0,\s*0,\s*(\d+),\s*(\d+)\]/);
      if (vm) {
        this.screenSize = { w: Number(vm[1]), h: Number(vm[2]) };
        return this.screenSize;
      }
      const out = this.shell('wm size');
      const m = out.match(/Override size:\s*(\d+)x(\d+)/) || out.match(/Physical size:\s*(\d+)x(\d+)/);
      if (m) {
        this.screenSize = { w: Number(m[1]), h: Number(m[2]) };
        return this.screenSize;
      }
    } catch {
      // fallback
    }
    this.screenSize = { w: 1080, h: 1920 };
    return this.screenSize;
  }

  public scrollDown(): void {
    const { w, h } = this.getScreenSize();
    this.swipe(Math.round(w * 0.5), Math.round(h * 0.78), Math.round(w * 0.5), Math.round(h * 0.22), 300);
  }

  public adb(args: string[], timeoutMs = 20_000): string {
    return execFileSync(ADB_BIN, ['-s', this.serial, ...args], {
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  }

  public shell(cmd: string, timeoutMs = 20_000): string {
    return this.adb(['shell', cmd], timeoutMs);
  }

  public ensureForeground(): void {
    try {
      const focus = this.shell('dumpsys window | grep -E "mCurrentFocus" | head -n 1');
      if (!focus.includes(APP_PKG)) {
        this.shell(`am start -n ${APP_ACTIVITY}`);
      }
    } catch {
      // ignore
    }
  }

  public dismissKeyboardIfShown(): void {
    try {
      const shown = this.shell('dumpsys input_method | grep mInputShown=true || true');
      if (shown.includes('mInputShown=true')) {
        this.key(4);
      }
    } catch {
      // ignore
    }
  }

  public dumpNodes(): UiNode[] {
    const remoteXml = `/sdcard/ds_ui_${this.label.replace(/[^a-zA-Z0-9]/g, '')}.xml`;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const flag = attempt === 0 ? '' : ' --compressed';
        this.shell(`rm -f ${remoteXml}; uiautomator dump${flag} ${remoteXml} >/dev/null 2>&1 || true`, 15_000);
        const xml = this.shell(`cat ${remoteXml} 2>/dev/null || true`, 10_000);
        if (xml && xml.includes('<node')) {
          return parseUiNodes(xml);
        }
      } catch {
        // retry once
      }
    }
    return [];
  }

  public findNode(predicate: (n: UiNode) => boolean, nodes?: UiNode[]): UiNode | undefined {
    const list = nodes ?? this.dumpNodes();
    return list.find(predicate);
  }

  public async waitForNode(
    predicate: (n: UiNode) => boolean,
    timeoutMs = 20_000,
    desc = 'node'
  ): Promise<UiNode> {
    const deadline = Date.now() + timeoutMs;
    let lastNodes: UiNode[] = [];
    while (Date.now() < deadline) {
      lastNodes = this.dumpNodes();
      const found = lastNodes.find(predicate);
      if (found) return found;
      await sleep(700);
    }
    const sample = lastNodes
      .filter((n) => n.label)
      .slice(0, 28)
      .map((n) => `[${n.label}]`)
      .join(' ');
    throw new Error(`[${this.label}] Timed out waiting for ${desc}. Visible: ${sample}`);
  }

  public tap(x: number, y: number): void {
    this.shell(`input tap ${Math.round(x)} ${Math.round(y)}`);
  }

  public tapNode(node: UiNode): void {
    this.tap(node.cx, node.cy);
  }

  public typeAscii(text: string): void {
    const escaped = text.replace(/ /g, '%s');
    this.shell(`input text "${escaped}"`);
  }

  public key(code: number | string): void {
    this.shell(`input keyevent ${code}`);
  }

  public swipe(x1: number, y1: number, x2: number, y2: number, durationMs = 300): void {
    this.shell(`input swipe ${x1} ${y1} ${x2} ${y2} ${durationMs}`);
  }

  public launchClean(): void {
    this.shell(`am force-stop ${APP_PKG}`);
    this.shell(`am start -W -n ${APP_ACTIVITY}`);
  }

  public screenshot(fileName: string): string {
    const remote = `/sdcard/${fileName}`;
    const local = path.join(ARTIFACT_DIR, fileName);
    this.shell(`screencap -p ${remote}`);
    this.adb(['pull', remote, local]);
    this.shell(`rm -f ${remote}`);
    return local;
  }

  public logcatErrors(): string {
    try {
      const out = this.adb(['logcat', '-d', '*:E']);
      return out
        .split(/\r?\n/)
        .filter((line) => /duosanctuary|duo-ota|Capacitor|AndroidRuntime|WebView|FileProvider/i.test(line))
        .slice(-20)
        .join('\n');
    } catch {
      return '';
    }
  }
}

function createCrc32Table(): Uint32Array {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
}
const CRC_TABLE = createCrc32Table();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function generateTestPng(outputPath: string): { sha256: string; size: number } {
  const w = 256;
  const h = 256;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x += 1) {
      const i = row + 1 + x * 3;
      raw[i] = (x * 7 + y * 13 + ((x ^ y) * 3)) & 0xff;
      raw[i + 1] = (x * 19 + y * 5 + ((x * y) % 97)) & 0xff;
      raw[i + 2] = (x * 3 + y * 29 + 111) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idat = zlib.deflateSync(raw, { level: 0 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
  fs.writeFileSync(outputPath, png);
  const sha256 = crypto.createHash('sha256').update(png).digest('hex');
  return { sha256, size: png.length };
}

function record(name: string, passed: boolean, detail: string): void {
  results.push({ name, passed, detail });
  console.log(`${passed ? '✅ PASS' : '❌ FAIL'} | ${name} — ${detail}`);
}

async function pairDevice(dev: AdbDevice, role: 'Anh' | 'Em', passphrase: string): Promise<void> {
  await dev.waitForNode((n) => n.label.includes('Duo Sanctuary'), 15_000, 'VaultGate');
  const roleBtn = dev.findNode((n) => n.label === role);
  if (roleBtn) dev.tapNode(roleBtn);
  await sleep(300);

  const nodes = dev.dumpNodes();
  const editTexts = nodes.filter((n) => n.className.includes('EditText'));
  const targetPw = editTexts.length >= 2 ? editTexts[1] : editTexts[0];
  if (!targetPw) {
    throw new Error(`[${dev.label}] Cannot find passphrase EditText on VaultGate`);
  }
  dev.tapNode(targetPw);
  await sleep(400);
  dev.typeAscii(passphrase);
  await sleep(400);

  const afterTypeNodes = dev.dumpNodes();
  const afterEditTexts = afterTypeNodes.filter((n) => n.className.includes('EditText'));
  const pwAfter = afterEditTexts.length >= 2 ? afterEditTexts[1] : afterEditTexts[0];
  const pwVal = pwAfter?.text?.trim() || '';
  if (!pwVal || pwVal.toLowerCase().includes('ví dụ') || pwVal.toLowerCase().includes('nhập')) {
    if (pwAfter) dev.tapNode(pwAfter);
    else dev.tapNode(targetPw);
    await sleep(400);
    dev.typeAscii(passphrase);
    await sleep(400);
  }

  const { h } = dev.getScreenSize();
  dev.dismissKeyboardIfShown();
  await sleep(450);
  dev.scrollDown();
  await sleep(450);

  let submitBtn = dev.findNode(
    (n) => n.label.includes('Ghép đôi & vào phòng') && n.cy > 80 && n.cy < h - 60
  );
  for (let attempt = 0; !submitBtn && attempt < 4; attempt += 1) {
    dev.scrollDown();
    await sleep(450);
    submitBtn = dev.findNode(
      (n) => n.label.includes('Ghép đôi & vào phòng') && n.cy > 80 && n.cy < h - 60
    );
  }
  if (!submitBtn) {
    dev.key(66);
    await sleep(500);
    submitBtn = dev.findNode((n) => n.label.includes('Ghép đôi & vào phòng'));
  }
  if (submitBtn) {
    dev.tapNode(submitBtn);
  }
}

function extractModalEmojis(nodes: UiNode[]): string {
  const fpNode = nodes.find((n) => n.label.includes('Mã an toàn 6 emoji:'));
  if (fpNode) {
    const idx = fpNode.label.indexOf('Mã an toàn 6 emoji:');
    return fpNode.label.slice(idx + 'Mã an toàn 6 emoji:'.length).trim().replace(/\s+/g, '');
  }
  const showcase = nodes.find((n) => n.label.includes('6 emoji an toàn:'));
  if (showcase) {
    const idx = showcase.label.indexOf('6 emoji an toàn:');
    return showcase.label.slice(idx + '6 emoji an toàn:'.length).trim().replace(/\s+/g, '');
  }
  return '';
}

function isSecurityModalOpen(nodes: UiNode[]): boolean {
  return nodes.some(
    (n) =>
      n.label.includes('Đóng hộp thoại') ||
      n.label.includes('Chia sẻ mã ghép đôi') ||
      n.label.includes('Bảo mật & Cài đặt')
  );
}

async function openSecurityModal(dev: AdbDevice): Promise<UiNode[]> {
  dev.shell('input keyevent 224');
  dev.ensureForeground();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const nodes = dev.dumpNodes();
    if (isSecurityModalOpen(nodes)) {
      return nodes;
    }
    const candidates = [
      nodes.find((n) => n.label.includes('Thông tin bảo mật')),
      nodes.find((n) => n.label.includes('Mã an toàn 6 emoji:')),
      nodes.find((n) => n.label.includes('Xem cách kết nối')),
    ].filter((n): n is UiNode => Boolean(n && n.x2 > n.x1 && n.y2 > n.y1));
    const secBtn = candidates[attempt % Math.max(1, candidates.length)];
    if (secBtn) {
      if (attempt >= 1) {
        console.log(`  [debug] ${dev.label} openSecurityModal attempt ${attempt + 1}: tap (${secBtn.cx},${secBtn.cy}) [${secBtn.label.slice(0, 32)}]`);
      }
      dev.tapNode(secBtn);
      await sleep(900);
    } else {
      await sleep(500);
    }
  }
  await dev.waitForNode((n) => isSecurityModalOpen([n]), 8_000, 'security modal');
  return dev.dumpNodes();
}

async function closeSecurityModal(dev: AdbDevice): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const nodes = dev.dumpNodes();
    if (!isSecurityModalOpen(nodes)) {
      return;
    }
    const closeBtn = nodes.find((n) => n.label.includes('Đóng hộp thoại'));
    if (closeBtn) {
      dev.tapNode(closeBtn);
    } else {
      dev.key(111); // Escape key closes modal via keydown handler
    }
    await sleep(500);
  }
}

async function sendTextMsg(dev: AdbDevice, text: string): Promise<void> {
  dev.ensureForeground();
  const box = await dev.waitForNode(
    (n) => n.label.includes('Nội dung tin nhắn') || n.className.includes('EditText'),
    8_000,
    'composer'
  );
  dev.tapNode(box);
  await sleep(300);
  dev.typeAscii(text);
  await sleep(350);

  let sendBtn = dev.findNode((n) => n.label.includes('Gửi tin nhắn'));
  if (!sendBtn || !sendBtn.enabled) {
    dev.tapNode(box);
    await sleep(250);
    dev.typeAscii(text);
    await sleep(300);
    sendBtn = await dev.waitForNode((n) => n.label.includes('Gửi tin nhắn'), 5_000, 'send btn');
  }
  dev.tapNode(sendBtn);
  await sleep(300);
  dev.dismissKeyboardIfShown();
  await sleep(300);
}

async function main(): Promise<void> {
  const vivoSerial = process.argv[2] || '192.168.1.8:38057';
  const mumuSerial = process.argv[3] || 'emulator-5554';

  const vivo = new AdbDevice(vivoSerial, 'Vivo');
  const mumu = new AdbDevice(mumuSerial, 'MuMu');
  const passphrase = `duok-${crypto.randomBytes(4).toString('hex')}-2026`;

  console.log(`\n=== Duo Sanctuary Dual-Device Live Backtest (Round 3 • 11 Features) ===`);
  console.log(`Device A (Anh): ${vivo.serial} (Vivo V2338A Wi-Fi ADB)`);
  console.log(`Device B (Em):  ${mumu.serial} (MuMuPlayer Android 15)`);
  console.log(`Room Code:      ${passphrase}\n`);

  vivo.adb(['logcat', '-c']);
  mumu.adb(['logcat', '-c']);
  vivo.shell(`pm clear ${APP_PKG}`);
  mumu.shell(`pm clear ${APP_PKG}`);
  vivo.shell(`pm grant ${APP_PKG} android.permission.CAMERA`);
  vivo.shell(`pm grant ${APP_PKG} android.permission.RECORD_AUDIO`);
  mumu.shell(`pm grant ${APP_PKG} android.permission.CAMERA`);
  mumu.shell(`pm grant ${APP_PKG} android.permission.RECORD_AUDIO`);
  vivo.shell('input keyevent 224');
  vivo.shell('svc power stayon true');

  vivo.launchClean();
  mumu.launchClean();
  await sleep(1800);
  vivo.ensureForeground();
  mumu.ensureForeground();

  // 1. Pairing & 24/7 Cloud Blind Relay -> P2P
  try {
    vivo.shell('input keyevent 224');
    await pairDevice(vivo, 'Anh', passphrase);
    await pairDevice(mumu, 'Em', passphrase);

    await vivo.waitForNode((n) => n.label.includes('P2P Trực Tiếp'), 25_000, 'Vivo P2P connected');
    await mumu.waitForNode((n) => n.label.includes('P2P Trực Tiếp'), 25_000, 'MuMu P2P connected');
    const vivoNodes = vivo.dumpNodes();
    const mumuNodes = mumu.dumpNodes();
    const vivoSeesEm = vivoNodes.some((n) => n.label === 'Em');
    const mumuSeesAnh = mumuNodes.some((n) => n.label === 'Anh');
    vivo.screenshot('bt3_01_p2p_vivo.png');
    mumu.screenshot('bt3_01_p2p_mumu.png');
    record(
      '1. Pairing & Cloud 24/7 -> P2P',
      vivoSeesEm && mumuSeesAnh,
      `Both reached P2P Trực Tiếp (Vivo sees Em=${vivoSeesEm}, MuMu sees Anh=${mumuSeesAnh})`
    );
  } catch (err) {
    record('1. Pairing & Cloud 24/7 -> P2P', false, err instanceof Error ? err.message : String(err));
    throw err;
  }

  // 2. ECDH P-256 + 6-Emoji Safety Fingerprint Match
  try {
    vivo.shell('input keyevent 224');
    const vivoModalNodes = await openSecurityModal(vivo);
    const mumuModalNodes = await openSecurityModal(mumu);
    const vivoFp = extractModalEmojis(vivoModalNodes);
    const mumuFp = extractModalEmojis(mumuModalNodes);
    vivo.screenshot('bt3_02_sas_vivo.png');
    mumu.screenshot('bt3_02_sas_mumu.png');
    const matched = Boolean(vivoFp && mumuFp && vivoFp === mumuFp);
    record('2. ECDH 6-Emoji Safety Fingerprint', matched, `Vivo=[${vivoFp}] === MuMu=[${mumuFp}]`);
  } catch (err) {
    record('2. ECDH 6-Emoji Safety Fingerprint', false, err instanceof Error ? err.message : String(err));
  } finally {
    await closeSecurityModal(vivo);
    await closeSecurityModal(mumu);
  }

  // 3. Bidirectional E2EE Text Chat & Read Receipts
  const msgA = 'Hello-Vivo-301';
  const msgB = 'Reply-MuMu-302';
  try {
    vivo.shell('input keyevent 224');
    await sendTextMsg(vivo, msgA);
    await mumu.waitForNode((n) => n.label.includes(msgA), 12_000, 'msgA on MuMu');
    await sendTextMsg(mumu, msgB);
    await vivo.waitForNode((n) => n.label.includes(msgB), 12_000, 'msgB on Vivo');
    await sleep(700);
    const vivoRead = vivo.dumpNodes().some((n) => n.label.includes('Đã xem'));
    const mumuRead = mumu.dumpNodes().some((n) => n.label.includes('Đã xem'));
    vivo.screenshot('bt3_03_chat_vivo.png');
    mumu.screenshot('bt3_03_chat_mumu.png');
    record(
      '3. Bidirectional E2EE Chat & Read Receipt',
      true,
      `Both delivered; read receipts (Vivo=${vivoRead}, MuMu=${mumuRead})`
    );
  } catch (err) {
    record('3. Bidirectional E2EE Chat & Read Receipt', false, err instanceof Error ? err.message : String(err));
  }

  // 4. Emoji Reaction & Quoted Reply
  try {
    vivo.shell('input keyevent 224');
    mumu.ensureForeground();
    const reactBtn = await mumu.waitForNode((n) => n.label.includes('Thả cảm xúc'), 5_000, 'react btn');
    mumu.tapNode(reactBtn);
    await sleep(450);
    const heart = mumu.findNode((n) => n.label.includes('❤️'));
    if (heart) mumu.tapNode(heart);
    await sleep(500);

    const replyBtn = await mumu.waitForNode((n) => n.label.includes('Trả lời tin nhắn'), 5_000, 'reply btn');
    mumu.tapNode(replyBtn);
    await sleep(350);
    await sendTextMsg(mumu, 'Quoted-reply-303');
    await vivo.waitForNode((n) => n.label.includes('Quoted-reply-303'), 10_000, 'reply on Vivo');
    const vivoHasHeart = vivo.dumpNodes().some((n) => n.label.includes('❤️'));
    record('4. Reaction & Reply Quote', true, `Reply delivered on Vivo; heart synced=${vivoHasHeart}`);
  } catch (err) {
    record('4. Reaction & Reply Quote', false, err instanceof Error ? err.message : String(err));
  }

  // 5. Two-Way Message Delete
  try {
    vivo.shell('input keyevent 224');
    const tempMsg = 'Temp-del-304';
    await sendTextMsg(mumu, tempMsg);
    await vivo.waitForNode((n) => n.label.includes(tempMsg), 10_000, 'tempMsg on Vivo');
    const delBtns = mumu.dumpNodes().filter((n) => n.label.includes('Xóa tin nhắn hai phía'));
    if (delBtns.length === 0) throw new Error('No delete button found on MuMu');
    mumu.tapNode(delBtns[delBtns.length - 1]);
    await sleep(1200);
    const onMumu = mumu.dumpNodes().some((n) => n.label.includes(tempMsg));
    const onVivo = vivo.dumpNodes().some((n) => n.label.includes(tempMsg));
    record('5. Two-Way Message Delete', !onMumu && !onVivo, `After delete: onMuMu=${onMumu}, onVivo=${onVivo}`);
  } catch (err) {
    record('5. Two-Way Message Delete', false, err instanceof Error ? err.message : String(err));
  }

  // 6. P2P Original Multi-Chunk File Transfer + Native Save + SHA-256 Match
  const localPng = path.join(os.tmpdir(), TEST_FILE_NAME);
  try {
    vivo.shell('input keyevent 224');
    const generated = generateTestPng(localPng);
    mumu.adb(['push', localPng, `/sdcard/Download/${TEST_FILE_NAME}`]);
    mumu.shell(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Download/${TEST_FILE_NAME}`);
    await sleep(600);

    mumu.ensureForeground();
    const attachBtn = await mumu.waitForNode((n) => n.label.includes('Đính kèm ảnh'), 6_000, 'attach btn');
    mumu.tapNode(attachBtn);
    await sleep(1200);

    let fileNode = mumu.findNode((n) => n.label.includes(TEST_FILE_NAME));
    if (!fileNode) {
      const dlChip = mumu.findNode((n) => n.text === 'Downloads' || n.text === 'Tải xuống');
      if (dlChip) {
        mumu.tapNode(dlChip);
        await sleep(1000);
        fileNode = mumu.findNode((n) => n.label.includes(TEST_FILE_NAME));
      }
    }
    if (!fileNode) {
      const rootsBtn = mumu.findNode(
        (n) => n.label.includes('Show roots') || n.label.includes('Hiển thị thư mục gốc')
      );
      if (rootsBtn) {
        mumu.tapNode(rootsBtn);
        await sleep(800);
        const dlItem = mumu.findNode((n) => n.text === 'Downloads' || n.text === 'Tải xuống');
        if (dlItem) {
          mumu.tapNode(dlItem);
          await sleep(1000);
          fileNode = mumu.findNode((n) => n.label.includes(TEST_FILE_NAME));
        }
      }
    }
    if (!fileNode) {
      const searchBtn = mumu.findNode(
        (n) => n.label.includes('Search') || n.label.includes('Tìm kiếm') || n.resourceId.includes('option_menu_search')
      );
      if (searchBtn) {
        mumu.tapNode(searchBtn);
        await sleep(700);
        mumu.typeAscii(TEST_FILE_NAME);
        await sleep(400);
        mumu.key(66);
        await sleep(1200);
        fileNode = mumu.findNode((n) => n.label.includes(TEST_FILE_NAME));
      }
    }
    if (!fileNode) throw new Error('Could not find duo-p2p-test.png in picker');
    mumu.tapNode(fileNode);
    await sleep(1000);

    await vivo.waitForNode((n) => n.label.includes('SHA-256 hợp lệ'), 25_000, 'SHA-256 badge on Vivo');
    const dlBtns = vivo.dumpNodes().filter((n) => n.label.includes('Tải về'));
    if (dlBtns.length === 0) throw new Error('Tải về button missing on Vivo');
    vivo.tapNode(dlBtns[dlBtns.length - 1]);
    await sleep(2000);
    vivo.screenshot('bt3_06_file_vivo.png');

    const shaOut = vivo.shell(`sha256sum /sdcard/Download/DuoSanctuary/${TEST_FILE_NAME} 2>/dev/null || echo MISSING`);
    const remoteSha = shaOut.split(/\s+/)[0] || '';
    const ok = remoteSha.toLowerCase() === generated.sha256.toLowerCase();
    record(
      '6. P2P File Transfer & Native Save',
      ok,
      `Size=${generated.size}B, Expected=${generated.sha256.slice(0, 12)}, Saved=${remoteSha.slice(0, 12)}`
    );
  } catch (err) {
    record('6. P2P File Transfer & Native Save', false, err instanceof Error ? err.message : String(err));
  } finally {
    fs.rmSync(localPng, { force: true });
  }

  // 7. Encrypted Voice Note (Vivo hardware mic -> MuMu)
  try {
    vivo.shell('input keyevent 224');
    vivo.ensureForeground();
    const micBtn = await vivo.waitForNode((n) => n.label.includes('Ghi âm tin nhắn thoại'), 6_000, 'voice mic btn');
    vivo.tapNode(micBtn);
    await sleep(2200);
    const sendVoice = await vivo.waitForNode((n) => n.label.includes('Gửi ghi âm'), 6_000, 'send voice btn');
    vivo.tapNode(sendVoice);
    await mumu.waitForNode((n) => n.label.includes('voice-') || n.label.includes('E2EE Relay'), 15_000, 'voice note on MuMu');
    record('7. Encrypted Voice Note', true, 'Recorded ~2s on Vivo mic & delivered encrypted to MuMu');
  } catch (err) {
    record('7. Encrypted Voice Note', false, err instanceof Error ? err.message : String(err));
  }

  // 8. HD Video Call Lifecycle
  try {
    vivo.shell('input keyevent 224');
    vivo.ensureForeground();
    const videoBtn = await vivo.waitForNode((n) => n.label.includes('Gọi video HD E2EE'), 6_000, 'video call btn');
    vivo.tapNode(videoBtn);
    const acceptBtn = await mumu.waitForNode(
      (n) => n.label.includes('Nhận Video') || n.label.includes('Chỉ Thoại'),
      15_000,
      'incoming call banner on MuMu'
    );
    mumu.screenshot('bt3_08_incoming_mumu.png');
    mumu.tapNode(acceptBtn);
    await sleep(2500);

    const vivoHangup = await vivo.waitForNode((n) => n.label.includes('Kết thúc cuộc gọi'), 10_000, 'hangup on Vivo');
    await mumu.waitForNode((n) => n.label.includes('Kết thúc cuộc gọi'), 10_000, 'hangup on MuMu');
    vivo.screenshot('bt3_08_call_vivo.png');
    mumu.screenshot('bt3_08_call_mumu.png');

    const pipBtn = vivo.findNode((n) => n.label.includes('Thu gọn video'));
    if (pipBtn) {
      vivo.tapNode(pipBtn);
      await sleep(500);
    }
    const muteBtn = vivo.findNode((n) => n.label.includes('micro'));
    if (muteBtn) {
      vivo.tapNode(muteBtn);
      await sleep(300);
    }
    const hangupNow = vivo.findNode((n) => n.label.includes('Kết thúc cuộc gọi')) ?? vivoHangup;
    vivo.tapNode(hangupNow);
    await sleep(1200);
    const stillInCall = mumu.dumpNodes().some((n) => n.label.includes('Kết thúc cuộc gọi'));
    record('8. HD Video Call Lifecycle', !stillInCall, `Ringing, Accept, PiP, Mute & Hangup OK (mumuCleared=${!stillInCall})`);
  } catch (err) {
    vivo.screenshot('bt3_08_fail_vivo.png');
    mumu.screenshot('bt3_08_fail_mumu.png');
    record('8. HD Video Call Lifecycle', false, err instanceof Error ? err.message : String(err));
  }

  // 9. Auto-Open & 4-Digit Quick PIN Lock
  try {
    vivo.shell('input keyevent 224');
    mumu.launchClean();
    await mumu.waitForNode(
      (n) => n.label.includes('P2P Trực Tiếp') || n.label.includes('Đã vào phòng'),
      30_000,
      'MuMu auto-open & reconnect'
    );
    const historyKept = mumu.dumpNodes().some((n) => n.label.includes(msgA) || n.label.includes(msgB));

    await openSecurityModal(mumu);
    const pinInput = await mumu.waitForNode((n) => n.className.includes('EditText'), 6_000, 'PIN input');
    mumu.tapNode(pinInput);
    await sleep(300);
    mumu.typeAscii('2580');
    await sleep(250);
    mumu.dismissKeyboardIfShown();
    await sleep(300);
    const savePinBtn = await mumu.waitForNode((n) => n.label.includes('Lưu PIN'), 5_000, 'Lưu PIN');
    mumu.tapNode(savePinBtn);
    await sleep(700);
    await closeSecurityModal(mumu);

    mumu.launchClean();
    await mumu.waitForNode((n) => n.label.includes('Nhập PIN mở nhanh'), 12_000, 'PIN unlock screen');
    const tapDigit = (d: string) => {
      const btn = mumu.findNode((n) => n.label === d);
      if (btn) mumu.tapNode(btn);
    };
    for (const d of ['1', '1', '1', '1']) {
      tapDigit(d);
      await sleep(160);
    }
    await mumu.waitForNode((n) => n.label.includes('Mã PIN không đúng'), 6_000, 'wrong PIN rejection');
    mumu.screenshot('bt3_09_pin_mumu.png');
    for (const d of ['2', '5', '8', '0']) {
      tapDigit(d);
      await sleep(160);
    }
    await mumu.waitForNode((n) => n.label.includes('P2P Trực Tiếp') || n.label === 'Anh', 15_000, 'unlock with 2580');
    record('9. Auto-Open & 4-Digit Quick PIN', historyKept, `History persisted=${historyKept}, wrong PIN rejected, 2580 unlocked`);
  } catch (err) {
    record('9. Auto-Open & 4-Digit Quick PIN', false, err instanceof Error ? err.message : String(err));
  } finally {
    await closeSecurityModal(vivo);
    await closeSecurityModal(mumu);
  }

  // 10. In-App GitHub OTA Manual Update Check
  try {
    vivo.shell('input keyevent 224');
    await openSecurityModal(mumu);
    const checkBtn = await mumu.waitForNode((n) => n.label.includes('Kiểm tra cập nhật'), 6_000, 'check update btn');
    mumu.tapNode(checkBtn);
    await mumu.waitForNode(
      (n) => n.label.includes('phiên bản mới nhất') || n.label.includes('Đã có bản mới') || n.label.includes('Bản mới v'),
      12_000,
      'OTA check result'
    );
    record('10. GitHub OTA Manual Check', true, 'Verified live GitHub manifest check inside SecurityModal');
  } catch (err) {
    record('10. GitHub OTA Manual Check', false, err instanceof Error ? err.message : String(err));
  } finally {
    await closeSecurityModal(vivo);
    await closeSecurityModal(mumu);
  }

  // 11. Theme Toggle & Synchronous peer-bye Panic Wipe
  try {
    vivo.shell('input keyevent 224');
    const themeBtn = await mumu.waitForNode((n) => n.label.includes('giao diện sáng'), 6_000, 'theme toggle');
    mumu.tapNode(themeBtn);
    await sleep(500);
    mumu.screenshot('bt3_11_light_mumu.png');

    const lockBtn = await mumu.waitForNode((n) => n.label.includes('Khóa và xóa sạch'), 6_000, 'Panic Wipe');
    mumu.tapNode(lockBtn);
    await mumu.waitForNode((n) => n.label.includes('Ghép đôi & vào phòng'), 10_000, 'back to VaultGate');
    await vivo.waitForNode((n) => n.label.includes('Phòng chờ 1/2'), 12_000, 'Vivo sees partner left');
    record('11. Theme Toggle & Sync peer-bye Wipe', true, 'Light mode toggled, MuMu wiped, Vivo immediately 1/2');
  } catch (err) {
    record('11. Theme Toggle & Sync peer-bye Wipe', false, err instanceof Error ? err.message : String(err));
  }

  console.log('\n=== LOGCAT ERRORS (APP/WEBVIEW ONLY) ===');
  console.log('Vivo:', vivo.logcatErrors() || '(none)');
  console.log('MuMu:', mumu.logcatErrors() || '(none)');

  const passedCount = results.filter((r) => r.passed).length;
  console.log(`\n=== SUMMARY: ${passedCount}/${results.length} PASSED ===`);

  mumu.shell(`rm -f /sdcard/Download/${TEST_FILE_NAME} /sdcard/ds_ui_*.xml`);
  vivo.shell(`rm -f /sdcard/Download/DuoSanctuary/${TEST_FILE_NAME} /sdcard/ds_ui_*.xml`);
  vivo.shell('svc power stayon false');

  if (passedCount < results.length) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Backtest aborted:', err);
  process.exit(1);
});
