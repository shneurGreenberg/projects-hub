import { isSafePublicUrl, scanObjectForSecrets } from './safety.mjs';

export const PROJECT_ID_REGEX = /^[a-z0-9][a-z0-9-]*$/;
export const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const FORBIDDEN_BOT_FIELDS = new Set(['visibility', 'hidden', 'hidden_fields']);

export function isValidDate(str) {
  if (typeof str !== 'string' || !DATE_REGEX.test(str)) return false;
  const d = new Date(`${str}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(str);
}

export function resolveVisibility(rawVisibility) {
  if (rawVisibility === undefined || rawVisibility === null || rawVisibility === '') {
    return { visibility: 'visible', warning: null };
  }
  if (rawVisibility === 'visible') {
    return { visibility: 'visible', warning: null };
  }
  if (rawVisibility === 'hidden' || rawVisibility === 'private') {
    return { visibility: 'hidden', warning: null };
  }
  return {
    visibility: 'hidden',
    warning: `Unrecognized visibility value "${String(rawVisibility)}" treated as hidden`,
  };
}

export function validateLinksList(links) {
  const errors = [];
  if (!Array.isArray(links)) {
    return ['links must be an array'];
  }
  links.forEach((item, i) => {
    if (!item || typeof item !== 'object') {
      errors.push(`links[${i}] must be an object with label and url`);
      return;
    }
    if (typeof item.label !== 'string' || !item.label.trim()) {
      errors.push(`links[${i}].label must be a non-empty string`);
    }
    const urlCheck = isSafePublicUrl(item.url);
    if (!urlCheck.ok) {
      errors.push(`links[${i}].url is invalid: ${urlCheck.reason}`);
    }
  });
  return errors;
}

export function validateUpdatePayload(payload, config, { isAdmin = false } = {}) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return ['Update payload must be a YAML/JSON object'];
  }

  // Check secrets anywhere in payload
  const secretIssues = scanObjectForSecrets(payload);
  for (const issue of secretIssues) {
    errors.push(`Sensitive/secret pattern detected in "${issue.field}" (${issue.rules.join(', ')})`);
  }

  // Forbid visibility changes by bots
  if (!isAdmin) {
    for (const key of FORBIDDEN_BOT_FIELDS) {
      if (key in payload) {
        errors.push(`Bots are not allowed to set "${key}"`);
      }
      if (payload.set && typeof payload.set === 'object' && key in payload.set) {
        errors.push(`Bots are not allowed to set "set.${key}"`);
      }
      if (payload.add && typeof payload.add === 'object' && key in payload.add) {
        errors.push(`Bots are not allowed to modify "add.${key}"`);
      }
      if (payload.remove && typeof payload.remove === 'object' && key in payload.remove) {
        errors.push(`Bots are not allowed to modify "remove.${key}"`);
      }
    }
  }

  if (typeof payload.project_id !== 'string' || !PROJECT_ID_REGEX.test(payload.project_id)) {
    errors.push('project_id is required and must match ^[a-z0-9][a-z0-9-]*$');
  }

  if (typeof payload.reported_by !== 'string' || !payload.reported_by.trim()) {
    errors.push('reported_by is required');
  }

  const action = payload.action || 'update';
  if (!['update', 'create', 'log'].includes(action)) {
    errors.push(`Invalid action "${action}" (expected update, create, or log)`);
  }

  if (payload.reported_at !== undefined) {
    const parsed = new Date(payload.reported_at);
    if (Number.isNaN(parsed.getTime())) {
      errors.push(`Invalid reported_at timestamp "${payload.reported_at}"`);
    }
  }

  const setObj = payload.set || {};
  if (payload.set !== undefined && (typeof setObj !== 'object' || Array.isArray(setObj))) {
    errors.push('set must be an object');
  } else {
    if ('category' in setObj && !config.categories.includes(setObj.category)) {
      errors.push(`Unknown category "${setObj.category}"`);
    }
    if ('status' in setObj && !(setObj.status in config.statuses)) {
      errors.push(`Unknown status "${setObj.status}"`);
    }
    if ('started' in setObj && setObj.started !== '' && !isValidDate(String(setObj.started))) {
      errors.push(`Invalid started date "${setObj.started}" (expected YYYY-MM-DD)`);
    }
    if ('updated' in setObj && !isValidDate(String(setObj.updated))) {
      errors.push(`Invalid updated date "${setObj.updated}" (expected YYYY-MM-DD)`);
    }
    if ('description' in setObj) {
      if (typeof setObj.description !== 'string' || !setObj.description.trim()) {
        errors.push('set.description cannot be empty');
      }
    }
    if ('link' in setObj) {
      const urlCheck = isSafePublicUrl(setObj.link);
      if (!urlCheck.ok) {
        errors.push(`Invalid set.link: ${urlCheck.reason}`);
      }
    }
    if ('links' in setObj) {
      errors.push(...validateLinksList(setObj.links));
    }
    if (isAdmin && 'visibility' in setObj) {
      if (!['visible', 'hidden', 'private'].includes(setObj.visibility)) {
        errors.push(`Invalid visibility "${setObj.visibility}"`);
      }
    }
    if (isAdmin && 'hidden_fields' in setObj) {
      if (!Array.isArray(setObj.hidden_fields)) {
        errors.push('set.hidden_fields must be an array');
      }
    }
  }

  if (payload.add !== undefined) {
    if (typeof payload.add !== 'object' || Array.isArray(payload.add)) {
      errors.push('add must be an object');
    } else if ('links' in payload.add) {
      errors.push(...validateLinksList(payload.add.links));
    }
  }

  if (payload.remove !== undefined && (typeof payload.remove !== 'object' || Array.isArray(payload.remove))) {
    errors.push('remove must be an object');
  }

  if (payload.log !== undefined && (typeof payload.log !== 'string' || !payload.log.trim())) {
    errors.push('log must be a non-empty string if provided');
  }

  return errors;
}

export function validateProjectForExport(data, config) {
  const errors = [];
  if (typeof data.project_id !== 'string' || !PROJECT_ID_REGEX.test(data.project_id)) {
    errors.push('Missing or invalid project_id');
  }
  if (typeof data.title !== 'string' || !data.title.trim()) {
    errors.push('Missing title');
  }
  if (typeof data.description !== 'string' || !data.description.trim()) {
    errors.push('Missing required description');
  }
  const linkCheck = isSafePublicUrl(data.link);
  if (!linkCheck.ok) {
    errors.push(`Missing or invalid required link (${linkCheck.reason})`);
  }
  if (!config.categories.includes(data.category)) {
    errors.push(`Unknown category "${data.category}"`);
  }
  if (!(data.status in config.statuses)) {
    errors.push(`Unknown status "${data.status}"`);
  }
  const hiddenFields = Array.isArray(data.hidden_fields) ? data.hidden_fields : [];
  for (const reqField of config.privacy.requiredPublicFields || ['title', 'description', 'link']) {
    if (hiddenFields.includes(reqField)) {
      errors.push(`Required field "${reqField}" is in hidden_fields; hide the entire project instead`);
    }
  }
  return errors;
}
