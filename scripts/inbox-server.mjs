import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { loadConfig } from './lib/config.mjs';
import { validateUpdatePayload } from './lib/validate.mjs';

const MAX_BODY_BYTES = 256 * 1024;

function safeTokenEquals(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function safeSlug(str) {
  return String(str || 'bot')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'bot';
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

export function createInboxServer({ config, token }) {
  if (!token || token.length < 16) {
    throw new Error('INBOX_AUTH_TOKEN must be set and at least 16 characters long');
  }

  return http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      return sendJson(res, 200, { ok: true });
    }

    if (req.method !== 'POST' || req.url !== '/api/updates') {
      return sendJson(res, 404, { error: 'Not found' });
    }

    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match || !safeTokenEquals(match[1], token)) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        sendJson(res, 413, { error: 'Payload too large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (res.writableEnded) return;
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return sendJson(res, 400, { error: 'Invalid JSON body' });
      }

      const errors = validateUpdatePayload(payload, config, { isAdmin: false });
      if (errors.length > 0) {
        return sendJson(res, 422, { error: 'Validation failed', details: errors });
      }

      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = `${ts}-${payload.project_id}-${safeSlug(payload.reported_by)}.json`;
      const inboxDir = config.resolvedPaths.inbox;
      fs.mkdirSync(inboxDir, { recursive: true });

      const tmpPath = path.join(inboxDir, `.${fileName}.tmp`);
      const finalPath = path.join(inboxDir, fileName);
      fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      fs.renameSync(tmpPath, finalPath);

      return sendJson(res, 202, {
        ok: true,
        queued: fileName,
      });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = loadConfig();
  const token = process.env.INBOX_AUTH_TOKEN;
  const host = process.env.INBOX_HOST || '127.0.0.1';
  const port = Number(process.env.INBOX_PORT || 8787);

  const server = createInboxServer({ config, token });
  server.listen(port, host, () => {
    console.log(`Projects Hub inbox server listening on http://${host}:${port}/api/updates`);
  });
}
