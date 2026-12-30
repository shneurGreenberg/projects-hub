import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './lib/config.mjs';
import { extractLogSection, parseNote, stripWikilinks } from './lib/frontmatter.mjs';
import { isSafePublicUrl, sanitizeText } from './lib/safety.mjs';
import { resolveVisibility, validateProjectForExport } from './lib/validate.mjs';
import { listMarkdownFiles } from './lib/vault.mjs';

function logExport(logsDir, line) {
  fs.mkdirSync(logsDir, { recursive: true });
  fs.appendFileSync(path.join(logsDir, 'export.log'), `[${new Date().toISOString()}] ${line}\n`, 'utf8');
}

export function buildExportData(config) {
  if (!config.projectsDir || !fs.existsSync(config.projectsDir)) {
    throw new Error(`Projects directory not found: ${config.projectsDir}`);
  }

  const excluded = new Set(config.excludedFiles || []);
  const files = listMarkdownFiles(config.projectsDir);
  const parsedNotes = [];

  for (const filePath of files) {
    const baseName = path.basename(filePath);
    if (excluded.has(baseName) || baseName.includes('.sync-conflict-')) continue;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = parseNote(raw);
    if (parsed.data.type !== 'project') continue;
    parsedNotes.push({ filePath, baseName, ...parsed });
  }

  // First pass: identify hidden projects and collect all their identifiers/titles
  const hiddenTerms = [];
  const warnings = [];
  const visibleNotes = [];
  let hiddenCount = 0;

  for (const note of parsedNotes) {
    const { visibility, warning } = resolveVisibility(note.data.visibility);
    if (warning) {
      warnings.push(`${note.baseName}: ${warning}`);
    }
    if (visibility === 'hidden') {
      hiddenCount++;
      if (note.data.project_id) hiddenTerms.push(String(note.data.project_id));
      if (note.data.title) hiddenTerms.push(String(note.data.title));
      hiddenTerms.push(note.baseName.replace(/\.md$/, ''));
      if (Array.isArray(note.data.aliases)) {
        for (const a of note.data.aliases) hiddenTerms.push(String(a));
      }
    } else {
      visibleNotes.push(note);
    }
  }

  // Second pass: validate, strip hidden_fields, sanitize & build public output
  const exportedProjects = [];
  const exportedNotes = new Map();
  const skipped = [];

  for (const note of visibleNotes) {
    const data = note.data;
    const errors = validateProjectForExport(data, config);
    if (errors.length > 0) {
      skipped.push({ file: note.baseName, project_id: data.project_id || null, errors });
      warnings.push(`Skipped ${note.baseName}: ${errors.join('; ')}`);
      continue;
    }

    const hiddenFields = new Set(Array.isArray(data.hidden_fields) ? data.hidden_fields : []);
    const allFindings = [];

    const cleanStr = (val) => {
      if (typeof val !== 'string') return '';
      const plain = stripWikilinks(val);
      const { sanitized, findings } = sanitizeText(plain, { hiddenTerms });
      allFindings.push(...findings);
      return sanitized.trim();
    };

    const title = cleanStr(data.title);
    const description = cleanStr(data.description);
    const link = String(data.link).trim();

    // Fail closed if redaction emptied required fields or left link unsafe
    if (!title || !description || !isSafePublicUrl(link).ok) {
      const reason = 'Required field became empty or unsafe after sanitization';
      skipped.push({ file: note.baseName, project_id: data.project_id, errors: [reason] });
      warnings.push(`FAIL-CLOSED ${note.baseName}: ${reason}`);
      continue;
    }

    const projectRecord = {
      project_id: data.project_id,
      title,
      category: data.category,
      status: data.status,
      updated: data.updated ? String(data.updated).slice(0, 10) : '',
      description,
      link,
    };

    if (!hiddenFields.has('started') && data.started) {
      projectRecord.started = String(data.started).slice(0, 10);
    }
    if (!hiddenFields.has('owner_bot') && data.owner_bot) {
      projectRecord.owner_bot = cleanStr(String(data.owner_bot));
    }
    if (!hiddenFields.has('summary') && data.summary) {
      projectRecord.summary = cleanStr(String(data.summary));
    }
    if (!hiddenFields.has('collaborators') && Array.isArray(data.collaborators)) {
      projectRecord.collaborators = data.collaborators
        .map((c) => cleanStr(String(c)))
        .filter(Boolean);
    }
    if (!hiddenFields.has('next_steps') && Array.isArray(data.next_steps)) {
      projectRecord.next_steps = data.next_steps
        .map((s) => cleanStr(String(s)))
        .filter(Boolean);
    }
    if (!hiddenFields.has('related') && Array.isArray(data.related)) {
      projectRecord.related = data.related
        .map((r) => cleanStr(String(r)))
        .filter(Boolean);
    }
    if (!hiddenFields.has('links') && Array.isArray(data.links)) {
      const safeLinks = [];
      for (const item of data.links) {
        if (!item || typeof item !== 'object') continue;
        if (!isSafePublicUrl(item.url).ok) {
          warnings.push(`${data.project_id}: dropped unsafe secondary link`);
          continue;
        }
        const label = cleanStr(String(item.label || 'קישור'));
        if (label) {
          safeLinks.push({ label, url: String(item.url).trim() });
        }
      }
      if (safeLinks.length > 0) {
        projectRecord.links = safeLinks;
      }
    }

    // Body and update log
    const { bodyWithoutLog, logEntries } = extractLogSection(note.body);
    let sanitizedBody = '';
    if (!hiddenFields.has('body')) {
      const { sanitized, findings } = sanitizeText(stripWikilinks(bodyWithoutLog), { hiddenTerms });
      allFindings.push(...findings);
      sanitizedBody = sanitized.trim();
    }

    let sanitizedLog = [];
    if (!hiddenFields.has('log')) {
      sanitizedLog = logEntries
        .map((entry) => ({
          date: entry.date,
          author: cleanStr(entry.author),
          text: cleanStr(entry.text),
        }))
        .filter((e) => e.text);
    }

    projectRecord.log = sanitizedLog;

    if (allFindings.length > 0) {
      const uniqueRules = [...new Set(allFindings)];
      warnings.push(
        `Redacted sensitive patterns in ${data.project_id}: [${uniqueRules.join(', ')}]`
      );
    }

    exportedProjects.push(projectRecord);
    exportedNotes.set(data.project_id, sanitizedBody);
  }

  // Sort by updated descending, then title
  exportedProjects.sort((a, b) => {
    const cmp = (b.updated || '').localeCompare(a.updated || '');
    if (cmp !== 0) return cmp;
    return a.title.localeCompare(b.title, 'he');
  });

  return {
    generated_at: new Date().toISOString(),
    categories: config.categories,
    statuses: config.statuses,
    projects: exportedProjects,
    notes: exportedNotes,
    stats: {
      totalNotesScanned: parsedNotes.length,
      hiddenCount,
      exportedCount: exportedProjects.length,
      skippedCount: skipped.length,
    },
    warnings,
    skipped,
  };
}

export function writeExportFiles(config, exportData) {
  const pubDir = config.resolvedPaths.published;
  const notesDir = path.join(pubDir, 'notes');
  fs.mkdirSync(notesDir, { recursive: true });

  const jsonPayload = {
    generated_at: exportData.generated_at,
    categories: exportData.categories,
    statuses: exportData.statuses,
    projects: exportData.projects,
  };

  const jsonPath = path.join(pubDir, 'projects.json');
  fs.writeFileSync(jsonPath, `${JSON.stringify(jsonPayload, null, 2)}\n`, 'utf8');

  const keepFiles = new Set();
  for (const [projectId, body] of exportData.notes.entries()) {
    const fileName = `${projectId}.md`;
    keepFiles.add(fileName);
    fs.writeFileSync(path.join(notesDir, fileName), `${body}\n`, 'utf8');
  }

  // Mirror deletions: remove any note file for a project that became hidden or was deleted
  const removed = [];
  for (const existing of fs.readdirSync(notesDir)) {
    if (existing.endsWith('.md') && !keepFiles.has(existing)) {
      fs.unlinkSync(path.join(notesDir, existing));
      removed.push(existing);
    }
  }

  return { jsonPath, removed };
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function commitAndPushPublished(config) {
  const cwd = config.repoRoot;
  const status = git(cwd, ['status', '--porcelain', 'published']);
  if (!status) {
    return { pushed: false, reason: 'no_changes' };
  }

  git(cwd, ['add', '--', 'published']);
  const staged = git(cwd, ['diff', '--cached', '--name-only', '--', 'published']);
  if (!staged) {
    return { pushed: false, reason: 'no_staged_changes' };
  }

  const msg = `chore(published): export sanitized projects (${new Date().toISOString().slice(0, 16)}Z)`;
  git(cwd, ['commit', '-m', msg, '--', 'published']);

  try {
    git(cwd, ['pull', '--rebase', 'origin', 'main']);
    git(cwd, ['push', 'origin', 'main']);
    return { pushed: true, commitMessage: msg };
  } catch (err) {
    logExport(config.resolvedPaths.logs, `PUSH_FAILED (local commit kept): ${err.message}`);
    return { pushed: false, reason: 'push_failed', error: err.message };
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dryRun = process.argv.includes('--dry-run');
  const noPush = process.argv.includes('--no-push');
  const config = loadConfig();

  const exportData = buildExportData(config);
  for (const w of exportData.warnings) {
    logExport(config.resolvedPaths.logs, `WARN ${w}`);
    console.warn(`WARN: ${w}`);
  }

  console.log(
    `Export summary: ${exportData.stats.exportedCount} visible & valid, ${exportData.stats.hiddenCount} hidden, ${exportData.stats.skippedCount} skipped.`
  );

  if (dryRun) {
    console.log('Dry run mode — no files written and nothing pushed.');
    process.exit(0);
  }

  const { removed } = writeExportFiles(config, exportData);
  logExport(
    config.resolvedPaths.logs,
    `EXPORTED ${exportData.stats.exportedCount} projects (removed ${removed.length} stale notes)`
  );

  if (!noPush) {
    const pushRes = commitAndPushPublished(config);
    console.log(`Git push result: ${JSON.stringify(pushRes)}`);
  }
}
