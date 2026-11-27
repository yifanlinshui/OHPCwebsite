import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
export function makeConfig(overrides = {}) {
  const dataDir = path.resolve(process.env.DATA_DIR || '.data');
  const config = {
    dataDir, port: Number(process.env.PORT || 3001), host: process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1'),
    production: process.env.NODE_ENV === 'production',
    publicOrigin: process.env.PUBLIC_ORIGIN || 'http://localhost:3001',
    clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
    maxUpload: Number(process.env.MAX_UPLOAD_BYTES || 1024 ** 3),
    userQuota: Number(process.env.USER_QUOTA_BYTES || 5 * 1024 ** 3),
    chunkBytes: Number(process.env.CHUNK_BYTES || 4 * 1024 ** 2),
    signingTool: process.env.HAP_SIGN_TOOL || '', javaBin: process.env.JAVA_BIN || 'java',
    scanner: process.env.CLAMSCAN_BIN || '', trustProxy: process.env.TRUST_PROXY === '1',
    now: () => new Date(), jobs: true, ...overrides,
  };
  config.dataDir = path.resolve(config.dataDir);
  for (const key of ['maxUpload', 'userQuota', 'chunkBytes']) {
    if (!Number.isSafeInteger(config[key]) || config[key] <= 0) throw new Error(`Invalid ${key}`);
  }
  if (config.chunkBytes > 16 * 1024 ** 2) throw new Error('CHUNK_BYTES must be at most 16 MiB');
  for (const folder of ['', 'uploads', 'assets', 'images']) fs.mkdirSync(path.join(config.dataDir, folder), { recursive: true });
  const secretFile = path.join(config.dataDir, 'secret.key');
  if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(48).toString('hex'), { mode: 0o600, flag: 'wx' });
  config.secret = fs.readFileSync(secretFile, 'utf8').trim();
  config.timestamp = () => config.now().toISOString();
  return config;
}

export function dataPath(config, relative) {
  const resolved = path.resolve(config.dataDir, relative);
  if (!resolved.startsWith(config.dataDir + path.sep)) throw new Error('Path outside data directory');
  return resolved;
}
