import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './lib/config.mjs';
import { detectSensitiveData, isSafePublicUrl } from './lib/safety.mjs';
import { PROJECT_ID_REGEX } from './lib/validate.mjs';

export function validatePublishedDirectory(config) {
  const pubDir = config.resolvedPaths.published;
  const jsonPath = path.join(pubDir, 'projects.json');
  const notesDir = path.join(pubDir, 'notes');
  const errors = [];

  if (!fs.existsSync(jsonPath)) {
    return { ok: false, errors: ['published/projects.json is missing'] };
  }

  let data;
  try {
    data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  } catch (err) {
    return { ok: false, errors: [`Invalid JSON in published/projects.json: ${err.message}`] };
  }

  if (!Array.isArray(data.projects)) {
    return { ok: false, errors: ['published/projects.json must have a "projects" array'] };
  }

  const seenIds = new Set();
  for (const project of data.projects) {
    if (!project.project_id || !PROJECT_ID_REGEX.test(project.project_id)) {
      errors.push(`Invalid project_id: ${project.project_id}`);
      continue;
    }
    if (seenIds.has(project.project_id)) {
      errors.push(`Duplicate project_id: ${project.project_id}`);
    }
    seenIds.add(project.project_id);

    if (project.visibility === 'hidden' || project.visibility === 'private') {
      errors.push(`Hidden project leaked into published/projects.json: ${project.project_id}`);
    }

    if (!project.title || !project.description) {
      errors.push(`Project ${project.project_id} is missing title or description`);
    }

    const linkCheck = isSafePublicUrl(project.link);
    if (!linkCheck.ok) {
      errors.push(`Project ${project.project_id} has unsafe/invalid main link: ${linkCheck.reason}`);
    }

    if (Array.isArray(project.links)) {
      for (const l of project.links) {
        const c = isSafePublicUrl(l?.url);
        if (!c.ok) {
          errors.push(`Project ${project.project_id} has unsafe secondary link: ${c.reason}`);
        }
      }
    }

    // Re-run safety filter on all serialized fields
    const serialized = JSON.stringify(project);
    const findings = detectSensitiveData(serialized);
    if (findings.length > 0) {
      errors.push(
        `Sensitive pattern(s) detected in published/projects.json for ${project.project_id}: ${findings.join(', ')}`
      );
    }

    const notePath = path.join(notesDir, `${project.project_id}.md`);
    if (fs.existsSync(notePath)) {
      const noteBody = fs.readFileSync(notePath, 'utf8');
      const noteFindings = detectSensitiveData(noteBody);
      if (noteFindings.length > 0) {
        errors.push(
          `Sensitive pattern(s) detected in published/notes/${project.project_id}.md: ${noteFindings.join(', ')}`
        );
      }
    }
  }

  // Ensure no orphan note files exist for non-listed projects
  if (fs.existsSync(notesDir)) {
    for (const file of fs.readdirSync(notesDir)) {
      if (!file.endsWith('.md')) continue;
      const id = file.replace(/\.md$/, '');
      if (!seenIds.has(id)) {
        errors.push(`Orphan note file in published/notes/: ${file}`);
      }
    }
  }

  return { ok: errors.length === 0, errors, count: data.projects.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = loadConfig();
  const result = validatePublishedDirectory(config);
  if (!result.ok) {
    console.error('Published data validation FAILED:');
    for (const e of result.errors) {
      console.error(` - ${e}`);
    }
    process.exit(1);
  }
  console.log(`Published data validation passed (${result.count} projects).`);
}
