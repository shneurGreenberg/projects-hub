import type { APIRoute } from 'astro';
import { loadProjectNoteMarkdown, loadPublishedData } from '../lib/data';

export const GET: APIRoute = () => {
  const data = loadPublishedData();
  const entries = (data.projects || []).map((project) => {
    const body = loadProjectNoteMarkdown(project.project_id);
    const parts = [
      project.project_id,
      project.title,
      project.category,
      project.status,
      project.owner_bot || '',
      project.description,
      project.summary || '',
      ...(project.collaborators || []),
      ...(project.next_steps || []),
      ...(project.related || []),
      body,
    ];
    return {
      id: project.project_id,
      text: parts.filter(Boolean).join(' '),
    };
  });

  return new Response(JSON.stringify(entries), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
