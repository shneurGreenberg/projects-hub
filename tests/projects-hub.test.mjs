import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildExportData, writeExportFiles } from '../scripts/export-and-push.mjs';
import { createInboxServer } from '../scripts/inbox-server.mjs';
import { loadConfig } from '../scripts/lib/config.mjs';
import { parseNote } from '../scripts/lib/frontmatter.mjs';
import { sanitizeText } from '../scripts/lib/safety.mjs';
import { runMerge } from '../scripts/merge-inbox.mjs';
import { validatePublishedDirectory } from '../scripts/validate-published.mjs';

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-hub-test-'));
  const vault = path.join(root, 'vault');
  const projectsDir = path.join(vault, '02 - פרויקטים');
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(path.join(root, 'inbox'), { recursive: true });
  fs.mkdirSync(path.join(root, 'admin-updates'), { recursive: true });
  fs.mkdirSync(path.join(root, 'published', 'notes'), { recursive: true });
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true });

  // Copy template
  fs.writeFileSync(
    path.join(projectsDir, '_תבנית פרויקט.md'),
    `---\ntags: [פרויקט]\ntype: project\nproject_id: ""\ntitle: ""\ncategory: אחר\nstatus: רעיון\nupdated: "{{date:YYYY-MM-DD}}"\ndescription: ""\nlink: ""\nvisibility: visible\n---\n\n# {{title}}\n\n## יומן עדכונים\n`,
    'utf8'
  );

  const config = loadConfig({
    repoRoot: root,
    vaultPath: vault,
  });

  return { root, vault, projectsDir, config };
}

test('merge-inbox updates existing project, preserves body, appends log, and is idempotent', () => {
  const { root, projectsDir, config } = makeTempEnv();
  const notePath = path.join(projectsDir, 'חלקי משאיות.md');
  const originalBody = '# חלקי משאיות\n\nתוכן קיים שאסור למחוק.\n';
  fs.writeFileSync(
    notePath,
    `---\ntags: [פרויקט]\ntype: project\nproject_id: truck-parts\ntitle: חלקי משאיות\ncategory: עסקים\nstatus: רעיון\nupdated: 2026-12-20\ndescription: מחקר ייבוא חלקי משאיות\nlink: https://example.org/truck-parts\nnext_steps:\n  - לחפש ספקים באירופה\n---\n${originalBody}`,
    'utf8'
  );

  const updateYaml = `project_id: truck-parts
action: update
reported_by: "🚛 חלקי משאיות"
reported_at: 2026-12-30T03:30:00Z
set:
  status: פעיל
  owner_bot: "🚛 חלקי משאיות"
add:
  collaborators: [שניאור]
  next_steps: [לבדוק ספקים בסין]
remove:
  next_steps: [לחפש ספקים באירופה]
log: "נאספו 26 לידים; הכיוון השתנה לייבוא מסין"
`;

  fs.writeFileSync(
    path.join(root, 'inbox', '2026-12-30T03-30-00Z-truck-parts-bot.yaml'),
    updateYaml,
    'utf8'
  );

  const { botResults } = runMerge(config);
  assert.equal(botResults.processed.length, 1);
  assert.equal(botResults.rejected.length, 0);

  const afterFirst = fs.readFileSync(notePath, 'utf8');
  const parsed = parseNote(afterFirst);
  assert.equal(parsed.data.status, 'פעיל');
  assert.deepEqual(parsed.data.next_steps, ['לבדוק ספקים בסין']);
  assert.deepEqual(parsed.data.collaborators, ['שניאור']);
  assert.ok(afterFirst.includes('תוכן קיים שאסור למחוק.'));
  assert.ok(afterFirst.includes('- 2026-12-30 · 🚛 חלקי משאיות · נאספו 26 לידים; הכיוון השתנה לייבוא מסין'));

  // Re-run exact same update -> idempotent (no duplicate log line or list item)
  fs.writeFileSync(
    path.join(root, 'inbox', '2026-12-30T03-30-01Z-truck-parts-bot.yaml'),
    updateYaml,
    'utf8'
  );
  runMerge(config);
  const afterSecond = fs.readFileSync(notePath, 'utf8');
  assert.equal(afterSecond, afterFirst);
});

test('merge-inbox creates new project only when title, description and link are provided', () => {
  const { root, projectsDir, config } = makeTempEnv();

  // Missing link -> rejected
  fs.writeFileSync(
    path.join(root, 'inbox', '2026-12-30T01-00-00Z-new-proj-bot.yaml'),
    `project_id: new-proj
title: פרויקט חדש
action: create
reported_by: בוט בדיקה
set:
  description: תיאור קצר של הפרויקט החדש
  category: עסקים
  status: רעיון
`,
    'utf8'
  );

  // Complete -> created
  fs.writeFileSync(
    path.join(root, 'inbox', '2026-12-30T02-00-00Z-good-proj-bot.yaml'),
    `project_id: good-proj
title: פרויקט תקין
action: create
reported_by: בוט בדיקה
set:
  description: תיאור ברור של הפרויקט התקין
  link: https://example.org/good-proj
  category: עסקים
  status: פעיל
`,
    'utf8'
  );

  const { botResults } = runMerge(config);
  assert.equal(botResults.rejected.length, 1);
  assert.ok(fs.existsSync(path.join(root, 'inbox', 'rejected', '2026-12-30T01-00-00Z-new-proj-bot.yaml.reason.txt')));
  assert.equal(botResults.processed.length, 1);
  assert.ok(fs.existsSync(path.join(projectsDir, 'פרויקט תקין.md')));
});

test('merge-inbox rejects bot visibility changes and preserves hidden state; admin updates can change visibility', () => {
  const { root, projectsDir, config } = makeTempEnv();
  const notePath = path.join(projectsDir, 'סודי.md');
  fs.writeFileSync(
    notePath,
    `---\ntags: [פרויקט]\ntype: project\nproject_id: secret-proj\ntitle: פרויקט סודי\ncategory: אישי\nstatus: פעיל\nupdated: 2026-12-20\ndescription: תיאור\nlink: https://example.org/secret\nvisibility: hidden\n---\n# פרויקט סודי\n`,
    'utf8'
  );

  // Bot tries to change visibility -> rejected
  fs.writeFileSync(
    path.join(root, 'inbox', '2026-12-30T01-00-00Z-secret-proj-bot.yaml'),
    `project_id: secret-proj
action: update
reported_by: בוט
set:
  visibility: visible
`,
    'utf8'
  );

  // Normal bot update to hidden project -> keeps it hidden
  fs.writeFileSync(
    path.join(root, 'inbox', '2026-12-30T02-00-00Z-secret-proj-bot.yaml'),
    `project_id: secret-proj
action: update
reported_by: בוט
log: עדכון פנימי
`,
    'utf8'
  );

  const { botResults } = runMerge(config);
  assert.equal(botResults.rejected.length, 1);
  assert.equal(botResults.processed.length, 1);
  assert.equal(parseNote(fs.readFileSync(notePath, 'utf8')).data.visibility, 'hidden');

  // Admin update CAN change visibility
  fs.writeFileSync(
    path.join(root, 'admin-updates', '2026-12-30T03-00-00Z-secret-proj-shneur.yaml'),
    `project_id: secret-proj
action: update
reported_by: שניאור
set:
  visibility: visible
`,
    'utf8'
  );
  const { adminResults } = runMerge(config);
  assert.equal(adminResults.processed.length, 1);
  assert.equal(parseNote(fs.readFileSync(notePath, 'utf8')).data.visibility, 'visible');
});

test('merge-inbox skips notes with Syncthing conflict files without deleting them', () => {
  const { root, projectsDir, config } = makeTempEnv();
  const notePath = path.join(projectsDir, 'קדיש.md');
  const conflictPath = path.join(projectsDir, 'קדיש.sync-conflict-20261230-010000-ABC.md');

  fs.writeFileSync(
    notePath,
    `---\ntags: [פרויקט]\ntype: project\nproject_id: kaddish-board\ntitle: קדיש\ncategory: קהילה וזיכרון\nstatus: פעיל\ndescription: לוח קדיש\nlink: https://example.org/kaddish\n---\n# קדיש\n`,
    'utf8'
  );
  fs.writeFileSync(conflictPath, '# conflict copy\n', 'utf8');
  fs.writeFileSync(
    path.join(root, 'inbox', '2026-12-30T01-00-00Z-kaddish-board-bot.yaml'),
    `project_id: kaddish-board\naction: update\nreported_by: קדישל\nlog: בדיקה\n`,
    'utf8'
  );

  const { botResults } = runMerge(config);
  assert.equal(botResults.skippedConflicts.length, 1);
  assert.ok(fs.existsSync(conflictPath), 'Conflict file must never be deleted');
});

test('export hides visibility:hidden/private/unknown, strips hidden_fields, redacts all sensitive data, and mirrors deletions', () => {
  const { projectsDir, config } = makeTempEnv();

  // Visible project with secrets, PII, hidden_fields, and reference to hidden project
  const pubNote = path.join(projectsDir, 'ציבורי.md');
  fs.writeFileSync(
    pubNote,
    `---\ntags: [פרויקט]\ntype: project\nproject_id: public-app\ntitle: אפליקציה ציבורית\ncategory: מערכות ובוטים\nstatus: פעיל\nupdated: 2026-12-30\ndescription: אפליקציה לניהול קהילה\nlink: https://example.org/public-app\ncollaborators: [שניאור, אדם פרטי]\nhidden_fields: [collaborators]\nrelated: ["[[פרויקט נסתר]]", "[[בית חב״ד]]"]\n---\n# אפליקציה ציבורית

פרטים רגילים על הפרויקט. קשור גם אל [[פרויקט נסתר]].
password: SuperSecret123!
Authorization: Bearer ghp_1234567890abcdefghijklmno1234567890
ת.ז: 000000018
טלפון: +972-50-123-4567
טלפון רוסי: +7 (913) 555-12-34
דרכון: AB1234567
כתובת מגורים: רחוב הרצל 15 דירה 4
vless://uuid@10.0.0.5:443?security=reality
postgres://admin:secret@192.168.1.10:5432/prod
`,
    'utf8'
  );

  // Hidden project
  fs.writeFileSync(
    path.join(projectsDir, 'נסתר.md'),
    `---\ntags: [פרויקט]\ntype: project\nproject_id: hidden-app\ntitle: פרויקט נסתר\ncategory: אישי\nstatus: פעיל\nupdated: 2026-12-30\ndescription: לא לפרסום\nlink: https://example.org/hidden\nvisibility: hidden\n---\n# פרויקט נסתר\n`,
    'utf8'
  );

  // Unknown visibility value -> must be treated as hidden
  fs.writeFileSync(
    path.join(projectsDir, 'שגוי.md'),
    `---\ntags: [פרויקט]\ntype: project\nproject_id: typo-vis\ntitle: שגיאת הקלדה\ncategory: אישי\nstatus: פעיל\nupdated: 2026-12-30\ndescription: בדיקה\nlink: https://example.org/typo\nvisibility: publci\n---\n`,
    'utf8'
  );

  const exportData = buildExportData(config);
  assert.equal(exportData.projects.length, 1);
  assert.equal(exportData.stats.hiddenCount, 2);

  const proj = exportData.projects[0];
  assert.equal(proj.project_id, 'public-app');
  assert.equal('collaborators' in proj, false, 'hidden_fields must be removed at export time');
  assert.deepEqual(proj.related, ['בית חב״ד'], 'Reference to hidden project must be omitted');

  const body = exportData.notes.get('public-app');
  for (const forbidden of [
    'SuperSecret123!',
    'ghp_1234567890',
    '000000018',
    '050-123-4567',
    '+972-50-123-4567',
    '913',
    'AB1234567',
    'רחוב הרצל 15',
    'vless://',
    'postgres://',
    '192.168.1.10',
    'פרויקט נסתר',
  ]) {
    assert.equal(body.includes(forbidden), false, `Exported body leaked: ${forbidden}`);
  }

  writeExportFiles(config, exportData);
  const validation = validatePublishedDirectory(config);
  assert.equal(validation.ok, true, `Expected valid published dir, got: ${validation.errors.join('; ')}`);

  // Now flip public-app to hidden and re-export -> generated note must be deleted
  const flipped = fs.readFileSync(pubNote, 'utf8').replace('status: פעיל', 'status: פעיל\nvisibility: hidden');
  fs.writeFileSync(pubNote, flipped, 'utf8');
  const secondExport = buildExportData(config);
  assert.equal(secondExport.projects.length, 0);
  const { removed } = writeExportFiles(config, secondExport);
  assert.deepEqual(removed, ['public-app.md']);
  assert.equal(fs.existsSync(path.join(config.resolvedPaths.published, 'notes', 'public-app.md')), false);
});

test('HTTP inbox server enforces Bearer auth, rejects bot visibility changes, and writes to inbox only', async () => {
  const { config } = makeTempEnv();
  const token = 'test-secret-token-1234567890';
  const server = createInboxServer({ config, token });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/api/updates`;

  try {
    // 1. Unauthorized
    const r1 = await fetch(url, { method: 'POST', body: '{}' });
    assert.equal(r1.status, 401);

    // 2. Bot trying to set visibility -> 422
    const r2 = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project_id: 'demo-proj',
        reported_by: 'בוט',
        set: { visibility: 'hidden' },
      }),
    });
    assert.equal(r2.status, 422);

    // 3. Valid update -> 202 and queued in inbox/
    const r3 = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project_id: 'demo-proj',
        action: 'log',
        reported_by: 'בוט בדיקה',
        log: 'בוצעה בדיקת HTTP בהצלחה',
      }),
    });
    assert.equal(r3.status, 202);
    const body = await r3.json();
    assert.equal(body.ok, true);
    assert.ok(fs.existsSync(path.join(config.resolvedPaths.inbox, body.queued)));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('sanitizeText redacts private keys and medical/tax labels without leaking values', () => {
  const sample = `-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA12345\n-----END RSA PRIVATE KEY-----\nתיק רפואי: אבחנה סודית`;
  const { sanitized, findings } = sanitizeText(sample);
  assert.ok(findings.includes('private_key_block'));
  assert.ok(findings.includes('tax_or_medical_labeled'));
  assert.equal(sanitized.includes('MIIEpAIBAAKCAQEA12345'), false);
  assert.equal(sanitized.includes('אבחנה סודית'), false);
});
