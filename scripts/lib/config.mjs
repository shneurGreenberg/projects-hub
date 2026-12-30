import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

export function loadConfig(overrides = {}) {
  const basePath = path.join(REPO_ROOT, 'hub.config.json');
  const base = JSON.parse(fs.readFileSync(basePath, 'utf8'));

  const localPath = path.join(REPO_ROOT, 'hub.local.json');
  let local = {};
  if (fs.existsSync(localPath)) {
    local = JSON.parse(fs.readFileSync(localPath, 'utf8'));
  }

  const merged = {
    ...base,
    ...local,
    ...overrides,
    paths: {
      ...base.paths,
      ...(local.paths || {}),
      ...(overrides.paths || {}),
    },
    privacy: {
      ...base.privacy,
      ...(local.privacy || {}),
      ...(overrides.privacy || {}),
    },
  };

  if (process.env.VAULT_PATH && !overrides.vaultPath) {
    merged.vaultPath = process.env.VAULT_PATH;
  }

  if (!merged.vaultPath) {
    // Fallback detection between Windows office PC and Linux laptop
    const candidates = [
      'D:\\Obsidian Vault',
      '/home/shneur-linux/Documents/Obsidian Vault',
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        merged.vaultPath = candidate;
        break;
      }
    }
  }

  merged.repoRoot = overrides.repoRoot || REPO_ROOT;
  merged.projectsDir = merged.vaultPath
    ? path.join(merged.vaultPath, merged.projectsSubdir)
    : null;

  merged.resolvedPaths = {
    inbox: path.resolve(merged.repoRoot, merged.paths.inbox),
    processed: path.resolve(merged.repoRoot, merged.paths.processed),
    rejected: path.resolve(merged.repoRoot, merged.paths.rejected),
    adminUpdates: path.resolve(merged.repoRoot, merged.paths.adminUpdates || 'admin-updates'),
    published: path.resolve(merged.repoRoot, merged.paths.published),
    logs: path.resolve(merged.repoRoot, merged.paths.logs),
  };

  return merged;
}

export function todayInTimezone(timezone = 'Asia/Novosibirsk', date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}
