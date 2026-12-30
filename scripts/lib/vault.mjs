import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function sha256(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function listMarkdownFiles(dir) {
  const results = [];
  if (!dir || !fs.existsSync(dir)) return results;

  function walk(current) {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) continue;
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(fullPath);
      }
    }
  }

  walk(dir);
  return results.sort();
}

export function findSyncthingConflicts(dir) {
  const conflicts = [];
  if (!dir || !fs.existsSync(dir)) return conflicts;

  function walk(current) {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) continue;
        walk(fullPath);
      } else if (entry.isFile() && entry.name.includes('.sync-conflict-')) {
        const baseName = entry.name.replace(/\.sync-conflict-[^.]*/, '');
        conflicts.push({
          conflictPath: fullPath,
          affectedPath: path.join(current, baseName),
        });
      }
    }
  }

  walk(dir);
  return conflicts;
}

export function readNoteSnapshot(filePath) {
  const stat = fs.statSync(filePath);
  const raw = fs.readFileSync(filePath, 'utf8');
  return {
    filePath,
    mtimeMs: stat.mtimeMs,
    hash: sha256(raw),
    raw,
  };
}

export function atomicWriteIfUnchanged(filePath, snapshot, newContent) {
  if (fs.existsSync(filePath)) {
    const currentStat = fs.statSync(filePath);
    const currentRaw = fs.readFileSync(filePath, 'utf8');
    const currentHash = sha256(currentRaw);
    if (
      snapshot &&
      (currentStat.mtimeMs !== snapshot.mtimeMs || currentHash !== snapshot.hash)
    ) {
      return { ok: false, reason: 'changed_on_disk' };
    }
  }

  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
  fs.writeFileSync(tmpPath, newContent, 'utf8');
  fs.renameSync(tmpPath, filePath);
  return { ok: true };
}
