const REDACTED = '[הוסר מטעמי פרטיות]';

function isValidIsraeliId(digits) {
  if (!/^\d{9}$/.test(digits)) return false;
  if (/^(\d)\1{8}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let inc = Number(digits[i]) * ((i % 2) + 1);
    if (inc > 9) inc -= 9;
    sum += inc;
  }
  return sum % 10 === 0;
}

function isValidLuhn(digits) {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

// High-confidence secret patterns that should reject bot updates outright
const SECRET_RULES = [
  { name: 'private_key_block', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
  { name: 'private_key_header', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g },
  { name: 'bearer_token', regex: /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi },
  { name: 'github_token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { name: 'openai_like_key', regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'google_api_key', regex: /\bAIza[0-9A-Za-z\-_]{35}\b/g },
  { name: 'slack_token', regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g },
  { name: 'aws_access_key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'jwt_token', regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { name: 'connection_string', regex: /\b(?:postgres(?:ql)?|mongodb(?:\+srv)?|mysql|redis|amqps?|mssql):\/\/[^\s"'<>]+/gi },
  { name: 'vpn_uri', regex: /\b(?:vless|vmess|trojan|ss|hysteria2?):\/\/[^\s"'<>]+/gi },
  { name: 'vpn_config_field', regex: /\b(?:PresharedKey|PrivateKey|AllowedIPs)\s*=\s*[^\r\n]+/gi },
  { name: 'secret_assignment', regex: /\b(?:password|passwd|pwd|api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|token)\s*[:=]\s*["']?[^\s"'`,;]{4,}["']?/gi },
  { name: 'hebrew_secret_assignment', regex: /(?:סיסמה|סיסמא|טוקן|מפתח\s*API|מפתח\s*פרטי)\s*[:=]\s*[^\s,;]{4,}/g },
];

// Additional PII / private-data rules applied during public export redaction
const PII_RULES = [
  { name: 'ssh_target', regex: /\bssh\s+(?:-[a-zA-Z0-9]+\s+)*[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+/g },
  { name: 'private_ip_or_port', regex: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|127\.0\.0\.1)(?::\d+)?\b/g },
  { name: 'ip_with_port', regex: /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}:\d{2,5}\b/g },
  { name: 'localhost_url', regex: /https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?[^\s)"'<>]*/gi },
  { name: 'phone_il', regex: /(?:\+972|00972)[-\s]?(?:5\d|[2-489])[-\s]?\d{3}[-\s]?\d{4}\b|\b05\d[-\s]?\d{3}[-\s]?\d{4}\b/g },
  { name: 'phone_ru', regex: /(?:\+7|8)[-\s]?\(?\d{3}\)?[-\s]?\d{3}[-\s]?\d{2}[-\s]?\d{2}\b/g },
  { name: 'phone_intl', regex: /\+\d{1,3}[-\s]?\(?\d{2,4}\)?[-\s]?\d{3,4}[-\s]?\d{3,4}\b/g },
  { name: 'passport_labeled', regex: /(?:דרכון|מספר דרכון|passport(?:\s*(?:no|num|number|#))?|паспорт)\s*[:=#-]?\s*[A-Z0-9][A-Z0-9\s-]{5,14}/gi },
  { name: 'israeli_id_labeled', regex: /(?:ת\.?ז\.?|תעודת זהות|מספר זהות|TZ|Israeli ID)\s*[:=#-]?\s*\d{8,9}/gi },
  { name: 'iban', regex: /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g },
  { name: 'bank_account_labeled', regex: /(?:מספר חשבון|חשבון בנק|סניף\s*\d+\s*חשבון|ИНН|СНИЛС|расчетный счет)\s*[:=#-]?\s*[\d\s/-]{6,22}/gi },
  { name: 'private_address_labeled', regex: /(?:כתובת מגורים|כתובת פרטית|כתובת בית|home address|private address|домашний адрес)\s*[:=-]\s*[^\r\n]+/gi },
  { name: 'tax_or_medical_labeled', regex: /(?:תיק רפואי|אבחנה רפואית|תרופות קבועות|תיק מס הכנסה|החזר מס אישי|medical record|tax id)\s*[:=-]\s*[^\r\n]+/gi },
];

export function detectSecrets(text) {
  if (typeof text !== 'string' || !text) return [];
  const findings = [];
  for (const rule of SECRET_RULES) {
    rule.regex.lastIndex = 0;
    if (rule.regex.test(text)) {
      findings.push(rule.name);
    }
  }
  return findings;
}

export function detectSensitiveData(text) {
  if (typeof text !== 'string' || !text) return [];
  const findings = [...detectSecrets(text)];
  for (const rule of PII_RULES) {
    rule.regex.lastIndex = 0;
    if (rule.regex.test(text)) {
      findings.push(rule.name);
    }
  }
  // Check standalone 9-digit Israeli IDs (only if surrounded by non-digits and valid checksum)
  const nineDigitMatches = text.match(/(?<!\d)\d{9}(?!\d)/g) || [];
  for (const m of nineDigitMatches) {
    if (isValidIsraeliId(m)) {
      findings.push('israeli_id_checksum');
      break;
    }
  }
  // Check credit cards
  const ccMatches = text.match(/(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g) || [];
  for (const m of ccMatches) {
    const digits = m.replace(/[^\d]/g, '');
    if (isValidLuhn(digits)) {
      findings.push('credit_card');
      break;
    }
  }
  return [...new Set(findings)];
}

export function sanitizeText(text, options = {}) {
  if (typeof text !== 'string') return { sanitized: text, findings: [] };
  let out = text;
  const findings = [];

  for (const rule of [...SECRET_RULES, ...PII_RULES]) {
    rule.regex.lastIndex = 0;
    if (rule.regex.test(out)) {
      findings.push(rule.name);
      rule.regex.lastIndex = 0;
      out = out.replace(rule.regex, REDACTED);
    }
  }

  // Redact Luhn-valid credit cards
  out = out.replace(/(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g, (match) => {
    const digits = match.replace(/[^\d]/g, '');
    if (isValidLuhn(digits)) {
      findings.push('credit_card');
      return REDACTED;
    }
    return match;
  });

  // Redact standalone 9-digit Israeli IDs passing checksum (skip common year/date/port ranges)
  out = out.replace(/(?<!\d)\d{9}(?!\d)/g, (match) => {
    if (isValidIsraeliId(match)) {
      findings.push('israeli_id_checksum');
      return REDACTED;
    }
    return match;
  });

  // Remove references to hidden projects
  const hiddenTerms = (options.hiddenTerms || [])
    .filter((t) => typeof t === 'string' && t.trim().length >= 2)
    .sort((a, b) => b.length - a.length);

  for (const term of hiddenTerms) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Remove [[term]] or [[term|...]] wikilinks completely
    const wikiRe = new RegExp(`\\[\\[${escaped}(?:\\|[^\\]]+)?\\]\\]`, 'gi');
    if (wikiRe.test(out)) {
      findings.push('hidden_project_ref');
      out = out.replace(wikiRe, '');
    }
    // Remove plain mentions of hidden title or project_id
    const plainRe = new RegExp(`(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`, 'giu');
    if (plainRe.test(out)) {
      findings.push('hidden_project_ref');
      out = out.replace(plainRe, '');
    }
  }

  return {
    sanitized: out,
    findings: [...new Set(findings)],
  };
}

export function isSafePublicUrl(urlStr) {
  if (typeof urlStr !== 'string' || !urlStr.trim()) {
    return { ok: false, reason: 'URL is empty' };
  }
  let parsed;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    return { ok: false, reason: 'URL is malformed' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: `Disallowed URL protocol: ${parsed.protocol}` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'URL contains embedded credentials' };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(?:1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
  ) {
    return { ok: false, reason: 'URL points to a local or private network address' };
  }
  const lowerQuery = parsed.search.toLowerCase();
  if (/(?:token|api_key|apikey|password|secret|key)=/.test(lowerQuery)) {
    return { ok: false, reason: 'URL query string appears to contain a secret' };
  }
  if (detectSecrets(urlStr).length > 0) {
    return { ok: false, reason: 'URL matched secret pattern' };
  }
  return { ok: true };
}

export function scanObjectForSecrets(obj, pathPrefix = '') {
  const issues = [];
  if (typeof obj === 'string') {
    const found = detectSecrets(obj);
    if (found.length > 0) {
      issues.push({ field: pathPrefix || 'value', rules: found });
    }
    return issues;
  }
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => {
      issues.push(...scanObjectForSecrets(item, `${pathPrefix}[${idx}]`));
    });
    return issues;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      const next = pathPrefix ? `${pathPrefix}.${k}` : k;
      issues.push(...scanObjectForSecrets(v, next));
    }
  }
  return issues;
}
