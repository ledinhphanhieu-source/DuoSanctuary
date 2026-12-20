import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import selfsigned from 'selfsigned';

export interface TlsMaterial {
  key: string;
  cert: string;
  lanIps: string[];
  certDir: string;
}

export function getLanIpv4Addresses(): string[] {
  const addresses = new Set<string>();
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) {
      continue;
    }
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        addresses.add(entry.address);
      }
    }
  }
  return Array.from(addresses).sort();
}

export async function ensureTlsCertificate(baseDir: string): Promise<TlsMaterial> {
  const certDir = path.join(baseDir, '.certs');
  const certPath = path.join(certDir, 'cert.pem');
  const keyPath = path.join(certDir, 'key.pem');
  const metaPath = path.join(certDir, 'ips.json');
  const lanIps = getLanIpv4Addresses();
  const desiredFingerprint = JSON.stringify(lanIps);

  if (fs.existsSync(certPath) && fs.existsSync(keyPath) && fs.existsSync(metaPath)) {
    try {
      const savedFingerprint = fs.readFileSync(metaPath, 'utf8').trim();
      const stat = fs.statSync(certPath);
      const ageDays = (Date.now() - stat.mtimeMs) / (1000 * 60 * 60 * 24);
      if (savedFingerprint === desiredFingerprint && ageDays < 180) {
        return {
          key: fs.readFileSync(keyPath, 'utf8'),
          cert: fs.readFileSync(certPath, 'utf8'),
          lanIps,
          certDir,
        };
      }
    } catch {
      // Regenerate certificate cleanly if metadata is unreadable.
    }
  }

  fs.mkdirSync(certDir, { recursive: true });

  const altNames: Array<{ type: 2; value: string } | { type: 7; ip: string }> = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
  ];

  for (const ip of lanIps) {
    altNames.push({ type: 7, ip });
  }

  const attrs = [{ name: 'commonName', value: 'Duo Sanctuary Local E2EE' }];
  const notBeforeDate = new Date();
  const notAfterDate = new Date(notBeforeDate.getTime() + 365 * 24 * 60 * 60 * 1000);

  const generated = await Promise.resolve(
    selfsigned.generate(attrs, {
      keySize: 2048,
      algorithm: 'sha256',
      notBeforeDate,
      notAfterDate,
      extensions: [
        { name: 'basicConstraints', cA: true },
        {
          name: 'keyUsage',
          keyCertSign: true,
          digitalSignature: true,
          keyEncipherment: true,
        },
        {
          name: 'extKeyUsage',
          serverAuth: true,
          clientAuth: true,
        },
        {
          name: 'subjectAltName',
          altNames,
        },
      ],
    })
  );

  const key = generated.private;
  const cert = generated.cert;

  fs.writeFileSync(keyPath, key, { mode: 0o600 });
  fs.writeFileSync(certPath, cert, { mode: 0o644 });
  fs.writeFileSync(metaPath, desiredFingerprint, { mode: 0o644 });

  return { key, cert, lanIps, certDir };
}
