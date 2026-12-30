import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { loadConfig, todayInTimezone } from './lib/config.mjs';
import {
  appendLogEntry,
  parseNote,
  setFrontmatterKey,
  updateFrontmatter,
} from './lib/frontmatter.mjs';
import { isSafePublicUrl } from './lib/safety.mjs';
import { validateUpdatePayload } from './lib/validate.mjs';
import {
  atomicWriteIfUnchanged,
  findSyncthingConflicts,
  listMarkdownFiles,
  readNoteSnapshot,
} from './lib/vault.mjs';

function appendMergeLog(logsDir, line) {
  fs.mkdirSync(logsDir, { recursive: true });
  const ts = new Date().toISOString();
  fs.appendFileSync(path.join(logsDir, 'merge.log'), `[${ts}] ${line}\n`, 'utf8');
}

function rejectFile(filePath, rejectedDir, reason) {
  fs.mkdirSync(rejectedDir, { recursive: true });
  const base = path.basename(filePath);
  const dest = path.join(rejectedDir, base);
  fs.renameSync(filePath, dest);
  fs.writeFileSync(`${dest}.reason.txt`, `${reason}\n`, 'utf8');
}

function moveToProcessed(filePath, processedDir) {
  fs.mkdirSync(processedDir, { recursive: true });
  const base = path.basename(filePath);
  const dest = path.join(processedDir, base);
  fs.renameSync(filePath, dest);
}

function parseUpdateFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  if (filePath.endsWith('.json')) {
    return JSON.parse(raw);
  }
  return YAML.parse(raw);
}

function findMatchingNotes(projectsDir, payload, excludedFiles) {
  const files = listMarkdownFiles(projectsDir);
  const excluded = new Set(excludedFiles || []);
  const byId = [];
  const byFallback = [];

  for (const filePath of files) {
    const baseName = path.basename(filePath);
    if (excluded.has(baseName) || baseName.includes('.sync-conflict-')) continue;
    const raw = fs.readFileSync(filePath, 'utf8');
    const { data } = parseNote(raw);

    if (data.project_id && data.project_id === payload.project_id) {
      byId.push(filePath);
      continue;
    }

    const fileStem = baseName.replace(/\.md$/, '');
    const aliases = Array.isArray(data.aliases) ? data.aliases.map(String) : [];
    const titleToMatch = payload.title || payload.set?.title;

    if (
      titleToMatch &&
      (data.title === titleToMatch ||
        fileStem === titleToMatch ||
        aliases.includes(titleToMatch))
    ) {
      byFallback.push(filePath);
    }
  }

  if (byId.length > 0) return byId;
  return byFallback;
}

function mergeListAdd(existing, toAdd, isLinks = false) {
  const current = Array.isArray(existing) ? [...existing] : [];
  const additions = Array.isArray(toAdd) ? toAdd : [toAdd];

  if (isLinks) {
    const urls = new Set(current.map((item) => item?.url));
    for (const item of additions) {
      if (item && item.url && !urls.has(item.url)) {
        current.push({ label: item.label, url: item.url });
        urls.add(item.url);
      }
    }
    return current;
  }

  const seen = new Set(current.map((x) => String(x)));
  for (const item of additions) {
    const str = String(item);
    if (!seen.has(str)) {
      current.push(item);
      seen.add(str);
    }
  }
  return current;
}

function mergeListRemove(existing, toRemove, isLinks = false) {
  const current = Array.isArray(existing) ? [...existing] : [];
  const removals = Array.isArray(toRemove) ? toRemove : [toRemove];

  if (isLinks) {
    const removeUrls = new Set(
      removals.map((r) => (typeof r === 'string' ? r : r?.url)).filter(Boolean)
    );
    return current.filter((item) => !removeUrls.has(item?.url));
  }

  const removeSet = new Set(removals.map((x) => String(x)));
  return current.filter((item) => !removeSet.has(String(item)));
}

function sanitizeFileName(title) {
  return title.replace(/[<>:"/\\|?*]/g, '-').trim();
}

function buildNewNoteFromTemplate(projectsDir, templateFile, payload, today) {
  const templatePath = path.join(projectsDir, templateFile);
  let baseContent;
  if (fs.existsSync(templatePath)) {
    baseContent = fs.readFileSync(templatePath, 'utf8')
      .replace(/\{\{date:YYYY-MM-DD\}\}/g, today)
      .replace(/\{\{title\}\}/g, payload.title);
  } else {
    baseContent = `---\ntags: [פרויקט]\ntype: project\n---\n\n# ${payload.title}\n\n## יומן עדכונים\n`;
  }

  return updateFrontmatter(baseContent, (doc) => {
    setFrontmatterKey(doc, 'type', 'project');
    setFrontmatterKey(doc, 'project_id', payload.project_id);
    setFrontmatterKey(doc, 'title', payload.title);
    setFrontmatterKey(doc, 'started', payload.set?.started || today);
    setFrontmatterKey(doc, 'updated', today);
    setFrontmatterKey(doc, 'visibility', 'visible');
  });
}

function applyPayloadToNote(rawContent, payload, today, { isAdmin = false } = {}) {
  let next = updateFrontmatter(rawContent, (doc, existing) => {
    setFrontmatterKey(doc, 'type', 'project');
    setFrontmatterKey(doc, 'project_id', payload.project_id);
    if (payload.title && !existing.title) {
      setFrontmatterKey(doc, 'title', payload.title);
    }

    const setObj = payload.set || {};
    for (const [key, value] of Object.entries(setObj)) {
      if (!isAdmin && ['visibility', 'hidden', 'hidden_fields'].includes(key)) {
        continue;
      }
      setFrontmatterKey(doc, key, value);
      existing[key] = value;
    }

    const addObj = payload.add || {};
    for (const [key, value] of Object.entries(addObj)) {
      if (!isAdmin && ['visibility', 'hidden', 'hidden_fields'].includes(key)) {
        continue;
      }
      const merged = mergeListAdd(existing[key], value, key === 'links');
      setFrontmatterKey(doc, key, merged);
      existing[key] = merged;
    }

    const removeObj = payload.remove || {};
    for (const [key, value] of Object.entries(removeObj)) {
      if (!isAdmin && ['visibility', 'hidden', 'hidden_fields'].includes(key)) {
        continue;
      }
      const filtered = mergeListRemove(existing[key], value, key === 'links');
      setFrontmatterKey(doc, key, filtered);
      existing[key] = filtered;
    }

    setFrontmatterKey(doc, 'updated', today);
  });

  if (payload.log) {
    const logDate = payload.reported_at
      ? todayInTimezone('Asia/Novosibirsk', new Date(payload.reported_at))
      : today;
    const entry = `${logDate} · ${payload.reported_by} · ${payload.log.trim()}`;
    next = appendLogEntry(next, entry);
  }

  return next;
}

export function processInboxDirectory(config, inboxDir, { isAdmin = false } = {}) {
  const results = {
    processed: [],
    rejected: [],
    skippedConflicts: [],
    warnings: [],
  };

  if (!fs.existsSync(inboxDir)) return results;

  const processedDir = isAdmin
    ? path.join(inboxDir, 'processed')
    : config.resolvedPaths.processed;
  const rejectedDir = isAdmin
    ? path.join(inboxDir, 'rejected')
    : config.resolvedPaths.rejected;

  const conflicts = findSyncthingConflicts(config.projectsDir);
  const conflictedPaths = new Set(conflicts.map((c) => path.resolve(c.affectedPath)));
  for (const c of conflicts) {
    const msg = `Syncthing conflict detected: ${c.conflictPath} (skipping ${c.affectedPath})`;
    appendMergeLog(config.resolvedPaths.logs, `WARN ${msg}`);
    results.warnings.push(msg);
  }

  const entries = fs.readdirSync(inboxDir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(ya?ml|json)$/i.test(e.name))
    .map((e) => {
      const fullPath = path.join(inboxDir, e.name);
      return { name: e.name, fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.mtimeMs - b.mtimeMs);

  const today = todayInTimezone(config.timezone);

  for (const entry of entries) {
    let payload;
    try {
      payload = parseUpdateFile(entry.fullPath);
    } catch (err) {
      const reason = `Failed to parse YAML/JSON: ${err.message}`;
      rejectFile(entry.fullPath, rejectedDir, reason);
      appendMergeLog(config.resolvedPaths.logs, `REJECT ${entry.name}: ${reason}`);
      results.rejected.push({ file: entry.name, reason });
      continue;
    }

    const validationErrors = validateUpdatePayload(payload, config, { isAdmin });
    if (validationErrors.length > 0) {
      const reason = validationErrors.join('; ');
      rejectFile(entry.fullPath, rejectedDir, reason);
      appendMergeLog(config.resolvedPaths.logs, `REJECT ${entry.name}: ${reason}`);
      results.rejected.push({ file: entry.name, reason });
      continue;
    }

    const matches = findMatchingNotes(config.projectsDir, payload, config.excludedFiles);
    if (matches.length > 1) {
      const reason = `Ambiguous project match (${matches.length} notes matched)`;
      rejectFile(entry.fullPath, rejectedDir, reason);
      appendMergeLog(config.resolvedPaths.logs, `REJECT ${entry.name}: ${reason}`);
      results.rejected.push({ file: entry.name, reason });
      continue;
    }

    let targetPath;
    let isNew = false;

    if (matches.length === 1) {
      targetPath = matches[0];
      if (conflictedPaths.has(path.resolve(targetPath))) {
        const msg = `Skipped ${entry.name} because ${path.basename(targetPath)} has a Syncthing conflict file`;
        appendMergeLog(config.resolvedPaths.logs, `SKIP ${msg}`);
        results.skippedConflicts.push({ file: entry.name, targetPath });
        continue;
      }
    } else {
      const title = payload.title || payload.set?.title;
      if (!title) {
        const reason = `Project "${payload.project_id}" not found and no title provided to create it`;
        rejectFile(entry.fullPath, rejectedDir, reason);
        appendMergeLog(config.resolvedPaths.logs, `REJECT ${entry.name}: ${reason}`);
        results.rejected.push({ file: entry.name, reason });
        continue;
      }

      const missing = [];
      const desc = payload.set?.description || payload.description;
      const link = payload.set?.link || payload.link;
      if (typeof desc !== 'string' || !desc.trim()) missing.push('description');
      if (!isSafePublicUrl(link).ok) missing.push('link');
      if (missing.length > 0) {
        const reason = `Creating a new project requires: ${missing.join(', ')}`;
        rejectFile(entry.fullPath, rejectedDir, reason);
        appendMergeLog(config.resolvedPaths.logs, `REJECT ${entry.name}: ${reason}`);
        results.rejected.push({ file: entry.name, reason });
        continue;
      }

      isNew = true;
      targetPath = path.join(config.projectsDir, `${sanitizeFileName(title)}.md`);
    }

    // Apply with optimistic concurrency check (retry once if modified concurrently)
    let written = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      let snapshot = null;
      let baseRaw;
      if (isNew && !fs.existsSync(targetPath)) {
        baseRaw = buildNewNoteFromTemplate(
          config.projectsDir,
          config.templateFile,
          { ...payload, title: payload.title || payload.set?.title },
          today
        );
      } else {
        snapshot = readNoteSnapshot(targetPath);
        baseRaw = snapshot.raw;
      }

      const updatedRaw = applyPayloadToNote(baseRaw, payload, today, { isAdmin });
      const res = atomicWriteIfUnchanged(targetPath, snapshot, updatedRaw);
      if (res.ok) {
        written = true;
        // Check if existing note still lacks description or link and log local warning
        const { data: afterData } = parseNote(updatedRaw);
        if (!afterData.description || !isSafePublicUrl(afterData.link).ok) {
          const warn = `Project "${afterData.project_id}" still lacks description or valid link; will be held from public export`;
          appendMergeLog(config.resolvedPaths.logs, `WARN ${warn}`);
          results.warnings.push(warn);
        }
        break;
      }
    }

    if (!written) {
      const msg = `Concurrent edit conflict on ${path.basename(targetPath)} — will retry on next run`;
      appendMergeLog(config.resolvedPaths.logs, `RETRY ${msg}`);
      results.warnings.push(msg);
      continue;
    }

    moveToProcessed(entry.fullPath, processedDir);
    appendMergeLog(
      config.resolvedPaths.logs,
      `${isNew ? 'CREATE' : 'UPDATE'} ${payload.project_id} <- ${entry.name} (by ${payload.reported_by})`
    );
    results.processed.push({ file: entry.name, project_id: payload.project_id, created: isNew });
  }

  return results;
}

export function runMerge(config) {
  const botResults = processInboxDirectory(config, config.resolvedPaths.inbox, { isAdmin: false });
  const adminResults = processInboxDirectory(config, config.resolvedPaths.adminUpdates, { isAdmin: true });
  return { botResults, adminResults };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = loadConfig();
  const { botResults, adminResults } = runMerge(config);
  console.log(
    `Merge complete. Bot inbox: ${botResults.processed.length} processed, ${botResults.rejected.length} rejected, ${botResults.skippedConflicts.length} skipped (conflicts).`
  );
  if (adminResults.processed.length || adminResults.rejected.length) {
    console.log(
      `Admin updates: ${adminResults.processed.length} processed, ${adminResults.rejected.length} rejected.`
    );
  }
}
