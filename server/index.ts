import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { RoomManager } from './roomManager.js';
import { ensureTlsCertificate, getLanIpv4Addresses } from './tls.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_DIST_DIR = path.join(ROOT_DIR, 'dist');

const MAX_WS_PAYLOAD_BYTES = 20 * 1024 * 1024;
const HEARTBEAT_INTERVAL_MS = 25_000;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self' ws: wss: blob: data: https://raw.githubusercontent.com https://api.github.com https://github.com https://objects.githubusercontent.com; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self), geolocation=()',
};

function applySecurityHeaders(res: http.ServerResponse): void {
  for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(header, value);
  }
}

function createRequestHandler(distDir: string, roomManager: RoomManager) {
  return (req: http.IncomingMessage, res: http.ServerResponse): void => {
    applySecurityHeaders(res);

    const reqUrl = new URL(req.url ?? '/', 'http://localhost');
    if (reqUrl.pathname === '/health') {
      const stats = roomManager.getStats();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ ok: true, mode: 'zero-knowledge-blind-relay', ...stats }));
      return;
    }

    if (reqUrl.pathname === '/DuoSanctuary.apk') {
      const apkPath = path.join(ROOT_DIR, 'DuoSanctuary.apk');
      if (!fs.existsSync(apkPath)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('DuoSanctuary.apk not built yet.');
        return;
      }
      const stat = fs.statSync(apkPath);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="DuoSanctuary.apk"',
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(apkPath).pipe(res);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const decodedPath = decodeURIComponent(reqUrl.pathname);
    const normalizedPath = path.normalize(decodedPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const relativeTarget = normalizedPath === '/' || normalizedPath === '\\' ? 'index.html' : normalizedPath.replace(/^[/\\]+/, '');
    const candidatePath = path.resolve(distDir, relativeTarget);

    if (!candidatePath.startsWith(distDir)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    let filePath = candidatePath;
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      if (path.extname(relativeTarget) === '') {
        filePath = path.join(distDir, 'index.html');
      } else {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
    }

    if (!fs.existsSync(filePath)) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Duo Sanctuary dist/ not built yet. Run "npm run build" first.');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const isHtml = ext === '.html' || path.basename(filePath) === 'sw.js';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': isHtml ? 'no-cache, no-store, must-revalidate' : 'public, max-age=31536000, immutable',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end();
    });
    stream.pipe(res);
  };
}

interface HeartbeatSocket extends WebSocket {
  isAlive?: boolean;
}

function attachWebSocketRelay(
  server: http.Server | https.Server,
  roomManager: RoomManager
): WebSocketServer {
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_WS_PAYLOAD_BYTES,
    perMessageDeflate: false,
  });

  wss.on('connection', (socket: HeartbeatSocket) => {
    socket.isAlive = true;

    socket.on('pong', () => {
      socket.isAlive = true;
    });

    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        return;
      }
      const raw = typeof data === 'string' ? data : data.toString('utf8');
      roomManager.handleRawMessage(socket, raw);
    });

    socket.on('close', () => {
      roomManager.handleDisconnect(socket);
    });

    socket.on('error', () => {
      roomManager.handleDisconnect(socket);
    });
  });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const hbClient = client as HeartbeatSocket;
      if (hbClient.isAlive === false) {
        hbClient.terminate();
        roomManager.handleDisconnect(hbClient);
        continue;
      }
      hbClient.isAlive = false;
      hbClient.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  return wss;
}

export interface SignalingServersOptions {
  httpPort?: number;
  httpsPort?: number;
  enableHttps?: boolean;
  host?: string;
  distDir?: string;
  certRootDir?: string;
}

export interface SignalingServersHandle {
  httpServer: http.Server;
  httpsServer: https.Server | null;
  httpPort: number;
  httpsPort: number | null;
  lanIps: string[];
  roomManager: RoomManager;
  close: () => Promise<void>;
}

function listenServer(server: http.Server | https.Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        resolve(addr.port);
      } else {
        resolve(port);
      }
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function closeServer(server: http.Server | https.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

export async function createSignalingServers(
  options: SignalingServersOptions = {}
): Promise<SignalingServersHandle> {
  const httpPort = options.httpPort ?? (Number(process.env.PORT) || 3000);
  const httpsPort = options.httpsPort ?? (Number(process.env.HTTPS_PORT) || 3443);
  const enableHttps = options.enableHttps ?? true;
  const host = options.host ?? '0.0.0.0';
  const distDir = options.distDir ?? DEFAULT_DIST_DIR;
  const certRootDir = options.certRootDir ?? ROOT_DIR;

  const roomManager = new RoomManager();
  const requestHandler = createRequestHandler(distDir, roomManager);

  const httpServer = http.createServer(requestHandler);
  const httpWss = attachWebSocketRelay(httpServer, roomManager);
  const boundHttpPort = await listenServer(httpServer, httpPort, host);

  let httpsServer: https.Server | null = null;
  let httpsWss: WebSocketServer | null = null;
  let boundHttpsPort: number | null = null;
  let lanIps = getLanIpv4Addresses();

  if (enableHttps) {
    const tlsMaterial = await ensureTlsCertificate(certRootDir);
    lanIps = tlsMaterial.lanIps;
    httpsServer = https.createServer({ key: tlsMaterial.key, cert: tlsMaterial.cert }, requestHandler);
    httpsWss = attachWebSocketRelay(httpsServer, roomManager);
    boundHttpsPort = await listenServer(httpsServer, httpsPort, host);
  }

  const close = async (): Promise<void> => {
    roomManager.clearAll();
    const tasks: Promise<void>[] = [
      new Promise((resolve) => httpWss.close(() => resolve())),
      closeServer(httpServer),
    ];
    if (httpsWss) {
      tasks.push(new Promise((resolve) => httpsWss.close(() => resolve())));
    }
    if (httpsServer) {
      tasks.push(closeServer(httpsServer));
    }
    await Promise.all(tasks);
  };

  return {
    httpServer,
    httpsServer,
    httpPort: boundHttpPort,
    httpsPort: boundHttpsPort,
    lanIps,
    roomManager,
    close,
  };
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  createSignalingServers()
    .then((handle) => {
      console.log('');
      console.log('==============================================================');
      console.log('  Duo Sanctuary • Zero-Knowledge Blind Relay Server READY');
      console.log('  Khong log IP | Khong log tin nhan | Khoa cung 2 nguoi/phong');
      console.log('==============================================================');
      console.log(`  PC (localhost):        http://localhost:${handle.httpPort}`);
      if (handle.httpsPort !== null) {
        console.log(`  PC (HTTPS):            https://localhost:${handle.httpsPort}`);
        if (handle.lanIps.length > 0) {
          console.log('  Dien thoai cung Wi-Fi (bat buoc HTTPS de mo Camera/E2EE):');
          for (const ip of handle.lanIps) {
            console.log(`    -> https://${ip}:${handle.httpsPort}`);
          }
          console.log('    (Lan dau mo tren dien thoai, bam Advanced -> Proceed)');
        }
      }
      console.log('');
      console.log('  Dung tu xa qua Internet (mien phi, khong lo du lieu):');
      console.log(`    Tailscale:  cai Tailscale tren 2 may -> mo https://<Tailscale-IP>:${handle.httpsPort ?? handle.httpPort}`);
      console.log(`    Tunnel:     cloudflared tunnel --url http://localhost:${handle.httpPort}`);
      console.log('==============================================================');
      console.log('');

      const shutdown = () => {
        handle
          .close()
          .then(() => process.exit(0))
          .catch(() => process.exit(1));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start Duo Sanctuary server:', err);
      process.exit(1);
    });
}
