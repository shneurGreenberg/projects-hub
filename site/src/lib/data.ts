import fs from 'node:fs';
import path from 'node:path';
import { marked } from 'marked';

export interface StatusMeta {
  label: string;
  icon: string;
  color: string;
  order: number;
}

export interface ProjectLink {
  label: string;
  url: string;
}

export interface LogEntry {
  date: string;
  author: string;
  text: string;
}

export interface PublishedProject {
  project_id: string;
  title: string;
  category: string;
  status: string;
  started?: string;
  updated: string;
  owner_bot?: string;
  description: string;
  link: string;
  links?: ProjectLink[];
  summary?: string;
  collaborators?: string[];
  next_steps?: string[];
  related?: string[];
  log?: LogEntry[];
}

export interface PublishedDataset {
  generated_at: string;
  categories: string[];
  statuses: Record<string, StatusMeta>;
  projects: PublishedProject[];
}

const PUBLISHED_DIR = path.resolve(process.cwd(), '..', 'published');

export function loadPublishedData(): PublishedDataset {
  const jsonPath = path.join(PUBLISHED_DIR, 'projects.json');
  if (!fs.existsSync(jsonPath)) {
    return {
      generated_at: new Date().toISOString(),
      categories: [],
      statuses: {},
      projects: [],
    };
  }
  const raw = fs.readFileSync(jsonPath, 'utf8');
  return JSON.parse(raw) as PublishedDataset;
}

export function loadProjectNoteMarkdown(projectId: string): string {
  const notePath = path.join(PUBLISHED_DIR, 'notes', `${projectId}.md`);
  if (!fs.existsSync(notePath)) return '';
  return fs.readFileSync(notePath, 'utf8').trim();
}

function escapeRawHtml(md: string): string {
  return md.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function renderSafeMarkdown(md: string): string {
  if (!md) return '';
  const safeMd = escapeRawHtml(md);
  return marked.parse(safeMd, { gfm: true, breaks: false }) as string;
}

export function withBase(subpath: string): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  const clean = subpath.replace(/^\//, '');
  return `${base}/${clean}`;
}
