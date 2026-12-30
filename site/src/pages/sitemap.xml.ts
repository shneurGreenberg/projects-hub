import type { APIRoute } from 'astro';
import { loadPublishedData } from '../lib/data';

export const GET: APIRoute = () => {
  const data = loadPublishedData();
  const baseUrl = 'https://shneurgreenberg.github.io/projects-hub';
  const urls = [
    `${baseUrl}/`,
    ...(data.projects || []).map((p) => `${baseUrl}/projects/${p.project_id}/`),
  ];

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map((u) => `  <url><loc>${u}</loc></url>`),
    '</urlset>',
  ].join('\n');

  return new Response(xml, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
};
