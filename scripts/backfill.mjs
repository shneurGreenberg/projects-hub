import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { loadConfig, todayInTimezone } from './lib/config.mjs';
import {
  parseNote,
  setFrontmatterKey,
  stripWikilinks,
  updateFrontmatter,
} from './lib/frontmatter.mjs';
import { isSafePublicUrl } from './lib/safety.mjs';
import { atomicWriteIfUnchanged, listMarkdownFiles, readNoteSnapshot } from './lib/vault.mjs';

const HEBREW_TO_LATIN = {
  א: 'a', ב: 'b', ג: 'g', ד: 'd', ה: 'h', ו: 'v', ז: 'z', ח: 'ch',
  ט: 't', י: 'y', כ: 'k', ך: 'k', ל: 'l', מ: 'm', ם: 'm', נ: 'n',
  ן: 'n', ס: 's', ע: 'a', פ: 'p', ף: 'f', צ: 'tz', ץ: 'tz', ק: 'k',
  ר: 'r', ש: 'sh', ת: 't',
};

const CURATED_SLUGS = {
  'מערכת קדיש': 'kaddish-board',
  'חלקי משאיות': 'truck-parts',
  'פרויקט לב - גיוס תרומות': 'lev-fundraising',
  'חנוכה נובוסיבירסק תשפ״ז': 'chanukah-novosibirsk-5787',
  'שליטת במה': 'stage-media-controller',
  'דוחות ישיבה': 'yeshiva-reports',
  'דוחות קרן יעל': 'yael-foundation-reports',
  'הודעות יארצייט': 'yahrzeit-messages',
  'יט כסלו התוועדות': 'yud-tet-kislev-farbrengen',
  'מוח שני': 'second-brain',
  'מסך בית הכנסת': 'synagogue-screen',
  'מערכת הפקת משחקי קופסה': 'board-game-production',
  'ערוץ יוטיוב מקהלת אור אבנר': 'or-avner-choir-youtube',
  'עריכת שיעורי הרב זלמן': 'rabbi-zalman-classes-editing',
  'HoloWindow 3D - חלון תלת-ממדי עם מעקב ראש': 'holowindow-3d',
};

export function slugifyProjectId(name) {
  if (CURATED_SLUGS[name]) return CURATED_SLUGS[name];
  let out = '';
  for (const ch of name.toLowerCase()) {
    if (/[a-z0-9]/.test(ch)) {
      out += ch;
    } else if (HEBREW_TO_LATIN[ch]) {
      out += HEBREW_TO_LATIN[ch];
    } else if (/[\s\-_—–/]/.test(ch)) {
      out += '-';
    }
  }
  return out.replace(/-+/g, '-').replace(/^-|-$/g, '') || 'project';
}

function normalizeTags(rawTags) {
  if (!rawTags) return [];
  if (Array.isArray(rawTags)) return rawTags.map((t) => String(t).trim());
  if (typeof rawTags === 'string') return [rawTags.trim()];
  return [];
}

function extractTitle(body, fileBase) {
  const h1 = body.match(/^#\s+(.+)$/m);
  if (h1) return h1[1].trim();
  return fileBase;
}

function extractFirstPublicUrl(text) {
  const matches = text.match(/https?:\/\/[^\s)>"'`\]]+/g) || [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?]+$/, '');
    if (isSafePublicUrl(cleaned).ok) {
      return cleaned;
    }
  }
  return '';
}

function extractAllPublicUrls(text) {
  const matches = text.match(/https?:\/\/[^\s)>"'`\]]+/g) || [];
  const seen = new Set();
  const out = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?]+$/, '');
    if (!seen.has(cleaned) && isSafePublicUrl(cleaned).ok) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

function extractOwnerBot(body) {
  const patterns = [
    /הבעלים הוא הבוט\s+([^\n.,]+)/,
    /נפתח הבוט\s+\*\*([^*]+)\*\*/,
    /בוט\s+אחראי[:\s]+([^\n.,]+)/,
    /הבוט\s+\*\*([^*]+)\*\*/,
  ];
  for (const re of patterns) {
    const m = body.match(re);
    if (m && m[1]) {
      return stripWikilinks(m[1]).trim();
    }
  }
  return 'שניאור';
}

function extractDescriptionAndSummary(body) {
  const lines = body.split(/\r?\n/);
  const paragraphs = [];
  let current = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (current.length > 0) {
        paragraphs.push(current.join(' '));
        current = [];
      }
      continue;
    }
    if (
      line.startsWith('#') ||
      line.startsWith('←') ||
      line.startsWith('>') ||
      line.startsWith('|') ||
      line.startsWith('```') ||
      /^#[^\s]+$/.test(line)
    ) {
      if (current.length > 0) {
        paragraphs.push(current.join(' '));
        current = [];
      }
      continue;
    }
    const clean = stripWikilinks(line)
      .replace(/^[-*]\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
    if (clean.length >= 12) {
      current.push(clean);
    }
  }
  if (current.length > 0) {
    paragraphs.push(current.join(' '));
  }

  const first = paragraphs[0] || '';
  const summary = first.length > 180 ? `${first.slice(0, 177).trim()}...` : first;
  const description = paragraphs.slice(0, 2).join(' ').slice(0, 420).trim();
  return { summary, description };
}

function guessCategory(title, body, categories) {
  const hay = `${title} ${body}`.toLowerCase();
  const rules = [
    { cat: 'קהילה וזיכרון', kw: ['קדיש', 'יארצייט', 'בית הכנסת', 'קהילה', 'ישיבה'] },
    { cat: 'אירועים וחגים', kw: ['חנוכה', 'כסלו', 'התוועדות', 'אירוע', 'במה', 'שליטת במה'] },
    { cat: 'תוכן ומדיה', kw: ['יוטיוב', 'שיעור', 'מקהלת', 'עריכת', 'וידאו', 'מדיה'] },
    { cat: 'גיוס וכספים', kw: ['תרומות', 'מענק', 'קרן יעל', 'גיוס', 'מימון'] },
    { cat: 'עסקים', kw: ['משאיות', 'ספקים', 'לידים', 'ייבוא', 'משחקי קופסה'] },
    { cat: 'משפחה ושורשים', kw: ['שורשים', 'גנאלוגיה', 'ארכיון משפחתי', 'משפחה'] },
    { cat: 'מערכות ובוטים', kw: ['מוח שני', 'בוט', 'אפליקציית', 'holowindow', 'webgl', 'מערכת'] },
  ];
  for (const r of rules) {
    if (categories.includes(r.cat) && r.kw.some((k) => hay.includes(k))) {
      return r.cat;
    }
  }
  return categories.includes('אחר') ? 'אחר' : categories[0];
}

function extractUnnotedSuggestions(openProjectsPath, knownTitles) {
  if (!fs.existsSync(openProjectsPath)) return [];
  const raw = fs.readFileSync(openProjectsPath, 'utf8');
  const suggestions = [];
  const seen = new Set();
  const normalizedKnown = knownTitles.map((t) => t.toLowerCase());

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    const bulletMatch = trimmed.match(/^[-*]\s+(?:\[[ xX]\]\s+)?\*\*([^*]{3,80})\*\*/);
    const headingMatch = trimmed.match(/^###\s+(.{3,80})$/);
    const candidate = (bulletMatch?.[1] || headingMatch?.[1] || '').trim();
    if (!candidate) continue;
    const clean = stripWikilinks(candidate).replace(/[:—–-]+$/, '').trim();
    if (!clean || clean.length < 3) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    const alreadyExists = normalizedKnown.some(
      (k) => k.includes(lower) || lower.includes(k)
    );
    if (!alreadyExists) {
      seen.add(lower);
      suggestions.push(clean);
    }
  }
  return suggestions;
}

export function generateBackfillProposal(config) {
  if (!config.projectsDir || !fs.existsSync(config.projectsDir)) {
    throw new Error(`Projects directory not found: ${config.projectsDir}`);
  }

  const excluded = new Set(config.excludedFiles || []);
  const files = listMarkdownFiles(config.projectsDir);
  const proposals = [];
  const missingRequired = [];
  const knownTitles = [];

  for (const filePath of files) {
    const baseName = path.basename(filePath);
    if (excluded.has(baseName)) continue;
    if (baseName.includes('.sync-conflict-')) continue;

    const raw = fs.readFileSync(filePath, 'utf8');
    const { data, body } = parseNote(raw);
    const tags = normalizeTags(data.tags);

    if (tags.includes('תבנית')) continue;
    if (!tags.includes('פרויקט') && data.type !== 'project') continue;

    const fileBase = baseName.replace(/\.md$/, '');
    const title = data.title || extractTitle(body, fileBase);
    knownTitles.push(title, fileBase);

    const projectId = data.project_id || slugifyProjectId(fileBase);
    const existingStatus = data.status && data.status in config.statuses ? data.status : null;
    const status = existingStatus || 'פעיל';
    const category = data.category && config.categories.includes(data.category)
      ? data.category
      : guessCategory(title, body, config.categories);
    const ownerBot = data.owner_bot || extractOwnerBot(body);
    const { summary: extractedSummary, description: extractedDesc } = extractDescriptionAndSummary(body);
    const description = data.description || extractedDesc;
    const summary = data.summary || extractedSummary;
    const mainLink = data.link || extractFirstPublicUrl(body);
    const extraUrls = extractAllPublicUrls(body).filter((u) => u !== mainLink);

    const missingFields = [];
    if (!description) missingFields.push('description');
    if (!mainLink) missingFields.push('link');

    const needsReview = missingFields.length > 0 || !existingStatus;
    const relPath = path.relative(config.projectsDir, filePath).replace(/\\/g, '/');

    const entry = {
      file: relPath,
      project_id: projectId,
      title,
      category,
      status,
      owner_bot: ownerBot,
      collaborators: Array.isArray(data.collaborators) ? data.collaborators : ['שניאור'],
      description,
      link: mainLink,
      links: Array.isArray(data.links)
        ? data.links
        : extraUrls.slice(0, 3).map((u, idx) => ({ label: `קישור ${idx + 1}`, url: u })),
      summary,
      visibility: data.visibility || 'visible',
      hidden_fields: Array.isArray(data.hidden_fields) ? data.hidden_fields : [],
      needs_review: needsReview,
      review_reasons: [
        ...(missingFields.length > 0 ? [`missing required: ${missingFields.join(', ')}`] : []),
        ...(!existingStatus ? ['status not explicitly set in note'] : []),
      ],
    };

    proposals.push(entry);
    if (missingFields.length > 0) {
      missingRequired.push({
        file: relPath,
        project_id: projectId,
        title,
        missing: missingFields,
      });
    }
  }

  const openProjectsPath = path.join(config.projectsDir, 'פרויקטים פתוחים.md');
  const unnotedSuggestions = extractUnnotedSuggestions(openProjectsPath, knownTitles);

  return {
    generated_at: new Date().toISOString(),
    vault_projects_dir: config.projectsDir,
    total_projects: proposals.length,
    missing_required_count: missingRequired.length,
    missing_required_fields: missingRequired,
    projects: proposals,
    unnoted_suggestions: unnotedSuggestions,
  };
}

export function applyBackfillProposal(config, proposalPath) {
  if (!fs.existsSync(proposalPath)) {
    throw new Error(`Proposal file not found: ${proposalPath}. Run without --apply first.`);
  }
  const proposal = YAML.parse(fs.readFileSync(proposalPath, 'utf8'));
  const today = todayInTimezone(config.timezone);
  const updatedFiles = [];

  for (const item of proposal.projects || []) {
    const fullPath = path.join(config.projectsDir, item.file);
    if (!fs.existsSync(fullPath)) continue;

    const snapshot = readNoteSnapshot(fullPath);
    const updatedContent = updateFrontmatter(snapshot.raw, (doc, existing) => {
      const defaults = {
        type: 'project',
        project_id: item.project_id,
        title: item.title,
        category: item.category,
        status: item.status,
        owner_bot: item.owner_bot,
        collaborators: item.collaborators,
        description: item.description,
        link: item.link,
        summary: item.summary,
        visibility: item.visibility || 'visible',
        hidden_fields: item.hidden_fields || [],
      };
      if (item.links && item.links.length > 0) {
        defaults.links = item.links;
      }
      if (item.needs_review) {
        defaults.needs_review = true;
      }

      for (const [k, v] of Object.entries(defaults)) {
        if (existing[k] === undefined || existing[k] === null) {
          setFrontmatterKey(doc, k, v);
        }
      }
      setFrontmatterKey(doc, 'updated', today);
    });

    const writeRes = atomicWriteIfUnchanged(fullPath, snapshot, updatedContent);
    if (!writeRes.ok) {
      throw new Error(`Concurrent modification detected while updating ${item.file}`);
    }
    updatedFiles.push(item.file);
  }

  return updatedFiles;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const apply = process.argv.includes('--apply');
  const config = loadConfig();
  const proposalPath = path.join(config.repoRoot, 'backfill-proposal.yaml');

  if (!apply) {
    const proposal = generateBackfillProposal(config);
    const header = [
      '# Backfill proposal — review and edit before running: npm run backfill:apply',
      '# Projects missing description or link will NOT be published until completed or hidden.',
      '',
    ].join('\n');
    fs.writeFileSync(proposalPath, header + YAML.stringify(proposal, { lineWidth: 0 }), 'utf8');
    console.log(`Dry run complete. Found ${proposal.total_projects} project notes.`);
    console.log(`Missing description or link: ${proposal.missing_required_count}`);
    console.log(`Unnoted suggestions from פרויקטים פתוחים.md: ${proposal.unnoted_suggestions.length}`);
    console.log(`Proposal written to: ${proposalPath}`);
  } else {
    const updated = applyBackfillProposal(config, proposalPath);
    console.log(`Applied backfill to ${updated.length} project notes.`);
  }
}
