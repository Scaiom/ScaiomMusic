#!/usr/bin/env node
/**
 * ScaiomMusic Listening Archive Cloud Sync Server
 *
 * 零第三方依赖纯 Node.js 20+ 轻量服务端（无需 npm install）。
 *
 * 环境变量：
 *   PORT        监听端口，默认 8787
 *   HOST        监听地址，默认 0.0.0.0
 *   AUTH_TOKEN  必填，Bearer 鉴权密钥（采用 SHA-256 + timingSafeEqual 常数时间比对）
 *   DATA_DIR    存档落盘目录，默认 /data
 *   MAX_BODY_MB 单次 PUT 最大请求体（MB），默认 10
 *
 * 端点：
 *   GET  /health          健康探针（免鉴权），返回 200 {"ok":true}
 *   GET  /api/v1/archive  拉取指定 profile 存档 JSON，首次返回 404 {"error":"not_found"}，附 ETag
 *   PUT  /api/v1/archive  校验合法 JSON 后原子重命名落盘，返回 200 {"ok":true,"bytes":...,"etag":...}
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const PORT_RAW = Number.parseInt(process.env.PORT || '8787', 10);
const PORT =
  Number.isInteger(PORT_RAW) && PORT_RAW >= 1 && PORT_RAW <= 65535
    ? PORT_RAW
    : 8787;

const HOST = (process.env.HOST || '0.0.0.0').trim() || '0.0.0.0';

const AUTH_TOKEN = (process.env.AUTH_TOKEN || '').trim();
if (!AUTH_TOKEN) {
  console.error(
    '[scaiom-cloud-sync] FATAL: 环境变量 AUTH_TOKEN 未设置。为防止数据裸奔，服务端拒绝无鉴权启动。'
  );
  console.error(
    '[scaiom-cloud-sync] 请设置强随机密钥，例如：AUTH_TOKEN=$(openssl rand -hex 32)'
  );
  process.exit(1);
}

const EXPECTED_TOKEN_DIGEST = crypto
  .createHash('sha256')
  .update(AUTH_TOKEN, 'utf8')
  .digest();

const DATA_DIR = path.resolve(process.env.DATA_DIR || '/data');

const MAX_BODY_MB_RAW = Number.parseFloat(process.env.MAX_BODY_MB || '10');
const MAX_BODY_MB =
  Number.isFinite(MAX_BODY_MB_RAW) && MAX_BODY_MB_RAW > 0
    ? Math.min(MAX_BODY_MB_RAW, 100)
    : 10;
const MAX_BODY_BYTES = Math.floor(MAX_BODY_MB * 1024 * 1024);

const PROFILE_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const DEFAULT_PROFILE = 'default';

/** Per-profile serialization lock to avoid concurrent atomic rename races */
const profileWriteLocks = new Map();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function computeEtag(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32);
}

function verifyBearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  const candidate = match[1].trim();
  if (!candidate) return false;
  const candidateDigest = crypto
    .createHash('sha256')
    .update(candidate, 'utf8')
    .digest();
  return crypto.timingSafeEqual(EXPECTED_TOKEN_DIGEST, candidateDigest);
}

function resolveProfile(req, urlObj) {
  const queryProfile = urlObj.searchParams.get('profile');
  const rawHeader = req.headers['x-scaiom-profile'];
  const headerProfile = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;

  let chosen = DEFAULT_PROFILE;
  if (queryProfile !== null && queryProfile.trim() !== '') {
    chosen = queryProfile.trim();
  } else if (typeof headerProfile === 'string' && headerProfile.trim() !== '') {
    chosen = headerProfile.trim();
  }

  if (!PROFILE_RE.test(chosen)) {
    return { ok: false, error: 'Profile ID 仅允许 1~64 位字母、数字、下划线或连字符' };
  }

  const filePath = path.resolve(DATA_DIR, `${chosen}.json`);
  const safePrefix = DATA_DIR.endsWith(path.sep)
    ? DATA_DIR
    : `${DATA_DIR}${path.sep}`;
  if (!filePath.startsWith(safePrefix)) {
    return { ok: false, error: '非法路径请求已被拦截' };
  }

  return { ok: true, profile: chosen, filePath };
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.byteLength),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes) {
    super(`请求体超过上限 ${maxBytes} 字节`);
    this.name = 'PayloadTooLargeError';
    this.maxBytes = maxBytes;
  }
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const contentLengthRaw = req.headers['content-length'];
    if (typeof contentLengthRaw === 'string' && contentLengthRaw.trim() !== '') {
      const declared = Number.parseInt(contentLengthRaw, 10);
      if (Number.isFinite(declared) && declared > maxBytes) {
        req.resume();
        reject(new PayloadTooLargeError(maxBytes));
        return;
      }
    }

    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        req.pause();
        fail(new PayloadTooLargeError(maxBytes));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, totalBytes));
    });

    req.on('error', (err) => fail(err));
    req.on('aborted', () => fail(new Error('客户端提前中断连接')));
  });
}

async function withProfileLock(profile, fn) {
  const prev = profileWriteLocks.get(profile) || Promise.resolve();
  let release;
  const next = new Promise((r) => {
    release = r;
  });
  const chained = prev.then(() => next);
  profileWriteLocks.set(profile, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (profileWriteLocks.get(profile) === chained) {
      profileWriteLocks.delete(profile);
    }
  }
}

async function atomicWriteFile(targetPath, buffer) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const suffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = `${targetPath}.${suffix}.tmp`;
  try {
    const handle = await fs.open(tmpPath, 'w', 0o600);
    try {
      await handle.writeFile(buffer);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Request Handler
// ---------------------------------------------------------------------------

async function handleRequest(req, res) {
  const startedAt = Date.now();
  const method = (req.method || 'GET').toUpperCase();
  const rawUrl = req.url || '/';

  let urlObj;
  try {
    urlObj = new URL(rawUrl, `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendJson(res, 400, { error: 'bad_request', message: '无效请求 URL' });
    return;
  }

  const pathname = urlObj.pathname;

  // 1. Unauthenticated Health Probe
  if (pathname === '/health') {
    if (method === 'HEAD') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end();
      return;
    }
    if (method !== 'GET') {
      sendJson(
        res,
        405,
        { error: 'method_not_allowed', message: '仅支持 GET / HEAD' },
        { Allow: 'GET, HEAD' }
      );
      return;
    }
    sendJson(res, 200, {
      ok: true,
      service: 'scaiom-cloud-sync',
      uptimeSec: Math.floor(process.uptime()),
    });
    return;
  }

  // 2. Archive Endpoint (/api/v1/archive)
  if (pathname === '/api/v1/archive') {
    if (!verifyBearerToken(req)) {
      sendJson(
        res,
        401,
        { error: 'unauthorized', message: '缺少或无效的 Bearer Token' },
        { 'WWW-Authenticate': 'Bearer realm="scaiom-cloud-sync"' }
      );
      logAccess(method, pathname, 401, startedAt);
      return;
    }

    const profileRes = resolveProfile(req, urlObj);
    if (!profileRes.ok) {
      sendJson(res, 400, {
        error: 'invalid_profile',
        message: profileRes.error,
      });
      logAccess(method, pathname, 400, startedAt);
      return;
    }

    const { profile, filePath } = profileRes;

    // GET / HEAD archive
    if (method === 'GET' || method === 'HEAD') {
      try {
        const content = await fs.readFile(filePath);
        const etag = computeEtag(content);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(content.byteLength),
          ETag: `"${etag}"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Scaiom-Profile': profile,
        });
        if (method === 'HEAD') {
          res.end();
        } else {
          res.end(content);
        }
        logAccess(method, pathname, 200, startedAt, profile, content.byteLength);
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          sendJson(res, 404, {
            error: 'not_found',
            profile,
            message: '云端尚无此命名空间的听歌档案',
          });
          logAccess(method, pathname, 404, startedAt, profile);
          return;
        }
        console.error('[scaiom-cloud-sync] GET archive failed:', err);
        sendJson(res, 500, {
          error: 'internal_error',
          message: '读取云端档案失败',
        });
        logAccess(method, pathname, 500, startedAt, profile);
      }
      return;
    }

    // PUT archive
    if (method === 'PUT') {
      let bodyBuffer;
      try {
        bodyBuffer = await readRequestBody(req, MAX_BODY_BYTES);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJson(
            res,
            413,
            {
              error: 'payload_too_large',
              maxBytes: err.maxBytes,
              message: `档案体积超过服务端上限（${MAX_BODY_MB} MB）`,
            },
            { Connection: 'close' }
          );
          logAccess(method, pathname, 413, startedAt, profile);
          return;
        }
        sendJson(res, 400, {
          error: 'bad_request',
          message: err instanceof Error ? err.message : '读取请求体失败',
        });
        logAccess(method, pathname, 400, startedAt, profile);
        return;
      }

      if (bodyBuffer.byteLength === 0) {
        sendJson(res, 400, {
          error: 'invalid_json',
          message: '请求体不能为空',
        });
        logAccess(method, pathname, 400, startedAt, profile);
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(bodyBuffer.toString('utf8'));
      } catch {
        sendJson(res, 400, {
          error: 'invalid_json',
          message: '请求体不是合法的 UTF-8 JSON',
        });
        logAccess(method, pathname, 400, startedAt, profile);
        return;
      }

      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        sendJson(res, 400, {
          error: 'invalid_json',
          message: '听歌档案根节点必须是 JSON 对象',
        });
        logAccess(method, pathname, 400, startedAt, profile);
        return;
      }

      try {
        const etag = computeEtag(bodyBuffer);
        await withProfileLock(profile, () => atomicWriteFile(filePath, bodyBuffer));
        sendJson(
          res,
          200,
          {
            ok: true,
            profile,
            bytes: bodyBuffer.byteLength,
            etag,
            updatedAt: Date.now(),
          },
          {
            ETag: `"${etag}"`,
            'X-Scaiom-Profile': profile,
          }
        );
        logAccess(method, pathname, 200, startedAt, profile, bodyBuffer.byteLength);
      } catch (err) {
        console.error('[scaiom-cloud-sync] PUT archive failed:', err);
        sendJson(res, 500, {
          error: 'internal_error',
          message: '原子落盘写入失败',
        });
        logAccess(method, pathname, 500, startedAt, profile);
      }
      return;
    }

    sendJson(
      res,
      405,
      { error: 'method_not_allowed', message: '仅支持 GET / HEAD / PUT' },
      { Allow: 'GET, HEAD, PUT' }
    );
    logAccess(method, pathname, 405, startedAt, profile);
    return;
  }

  // 3. Fallback 404
  sendJson(res, 404, {
    error: 'route_not_found',
    message: '未知路径，可用端点：GET /health、GET|PUT /api/v1/archive',
  });
  logAccess(method, pathname, 404, startedAt);
}

function logAccess(method, pathname, status, startedAt, profile, bytes) {
  const ms = Date.now() - startedAt;
  const parts = [
    `[scaiom-cloud-sync]`,
    new Date().toISOString(),
    method,
    pathname,
    `status=${status}`,
    `latency=${ms}ms`,
  ];
  if (profile) parts.push(`profile=${profile}`);
  if (typeof bytes === 'number') parts.push(`bytes=${bytes}`);
  console.log(parts.join(' '));
}

// ---------------------------------------------------------------------------
// Server Bootstrap & Graceful Shutdown
// ---------------------------------------------------------------------------

await fs.mkdir(DATA_DIR, { recursive: true });

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error('[scaiom-cloud-sync] Unhandled request error:', err);
    sendJson(res, 500, { error: 'internal_error', message: '服务端内部错误' });
  });
});

server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 65_000;

server.listen(PORT, HOST, () => {
  console.log(
    `[scaiom-cloud-sync] Listening on http://${HOST}:${PORT} (DATA_DIR=${DATA_DIR}, MAX_BODY_MB=${MAX_BODY_MB})`
  );
});

function shutdown(signal) {
  console.log(`[scaiom-cloud-sync] Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => {
    process.exit(1);
  }, 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
