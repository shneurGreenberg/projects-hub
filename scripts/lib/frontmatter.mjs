import YAML from 'yaml';

const FM_REGEX = /^---(\r?\n)([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export function detectEol(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

export function parseNote(rawText) {
  const eol = detectEol(rawText);
  const match = rawText.match(FM_REGEX);
  if (!match) {
    const doc = new YAML.Document({});
    return {
      hasFrontmatter: false,
      frontmatterRaw: '',
      doc,
      data: {},
      body: rawText,
      eol,
    };
  }

  const frontmatterRaw = match[2];
  const body = rawText.slice(match[0].length);
  const doc = YAML.parseDocument(frontmatterRaw, { keepSourceTokens: true });
  const data = doc.toJS() || {};

  return {
    hasFrontmatter: true,
    frontmatterRaw,
    doc,
    data: typeof data === 'object' && !Array.isArray(data) ? data : {},
    body,
    eol,
  };
}

export function serializeNote(doc, body, eol = '\n') {
  let yamlStr = doc.toString({
    lineWidth: 0,
    defaultStringType: 'PLAIN',
    defaultKeyType: 'PLAIN',
  });
  // Normalize YAML newlines to match file EOL
  yamlStr = yamlStr.replace(/\r?\n/g, eol).replace(/(\r?\n)+$/, '');
  const normalizedBody = body;
  return `---${eol}${yamlStr}${eol}---${eol}${normalizedBody}`;
}

export function updateFrontmatter(rawText, mutator) {
  const parsed = parseNote(rawText);
  if (!parsed.doc.contents || !YAML.isMap(parsed.doc.contents)) {
    parsed.doc.contents = parsed.doc.createNode({});
  }
  mutator(parsed.doc, parsed.data);
  return serializeNote(parsed.doc, parsed.body, parsed.eol);
}

export function setFrontmatterKey(doc, key, value) {
  if (!doc.contents || !YAML.isMap(doc.contents)) {
    doc.contents = doc.createNode({});
  }
  const existing = doc.contents.get(key, true);
  if (existing !== undefined) {
    doc.set(key, value);
  } else {
    doc.add({ key, value });
  }
}

export function appendLogEntry(rawText, formattedEntry) {
  const eol = detectEol(rawText);
  const lineToAdd = `- ${formattedEntry.trim()}`;
  const headingRegex = /^##\s+יומן עדכונים\s*$/m;
  const match = rawText.match(headingRegex);

  if (!match) {
    const trimmed = rawText.replace(/(\r?\n)*$/, '');
    return `${trimmed}${eol}${eol}## יומן עדכונים${eol}${lineToAdd}${eol}`;
  }

  const headingStart = match.index;
  const afterHeading = headingStart + match[0].length;
  const rest = rawText.slice(afterHeading);

  // Find next H2 heading (if any) to scope the log section
  const nextHeadingMatch = rest.match(/\r?\n##\s+/);
  const sectionEndOffset = nextHeadingMatch ? nextHeadingMatch.index : rest.length;
  const logSection = rest.slice(0, sectionEndOffset);

  // Idempotency check: exact line already present
  const existingLines = logSection.split(/\r?\n/).map((l) => l.trim());
  if (existingLines.includes(lineToAdd)) {
    return rawText;
  }

  const beforeSectionEnd = rawText.slice(0, afterHeading + sectionEndOffset).replace(/(\r?\n)*$/, '');
  const afterSectionEnd = rawText.slice(afterHeading + sectionEndOffset);

  if (afterSectionEnd) {
    return `${beforeSectionEnd}${eol}${lineToAdd}${eol}${afterSectionEnd}`;
  }
  return `${beforeSectionEnd}${eol}${lineToAdd}${eol}`;
}

export function extractLogSection(body) {
  const headingRegex = /^##\s+יומן עדכונים\s*$/m;
  const match = body.match(headingRegex);
  if (!match) {
    return { bodyWithoutLog: body, logEntries: [] };
  }

  const start = match.index;
  const afterHeading = start + match[0].length;
  const rest = body.slice(afterHeading);
  const nextHeadingMatch = rest.match(/\r?\n##\s+/);
  const sectionEndOffset = nextHeadingMatch ? nextHeadingMatch.index : rest.length;
  const logText = rest.slice(0, sectionEndOffset);

  const logEntries = [];
  for (const rawLine of logText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('- ')) continue;
    const content = line.slice(2).trim();
    // Expected format: YYYY-MM-DD · <author> · <text>
    const parts = content.split(/\s*·\s*/);
    if (parts.length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(parts[0])) {
      logEntries.push({
        date: parts[0],
        author: parts[1],
        text: parts.slice(2).join(' · '),
        raw: content,
      });
    } else {
      logEntries.push({
        date: '',
        author: '',
        text: content,
        raw: content,
      });
    }
  }

  const before = body.slice(0, start).replace(/(\r?\n)*$/, '');
  const after = rest.slice(sectionEndOffset);
  const bodyWithoutLog = after ? `${before}\n\n${after.replace(/^(\r?\n)+/, '')}` : before;

  return { bodyWithoutLog, logEntries };
}

export function stripWikilinks(text) {
  if (typeof text !== 'string') return text;
  // [[target|alias]] -> alias, [[target]] -> target
  return text.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1');
}
