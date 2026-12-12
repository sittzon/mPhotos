import type { RequestHandler } from '@sveltejs/kit';
import { getGuidSet } from '$lib/server/db';

// GET /api/favorites: all guids
export const GET: RequestHandler = async () =>
    new Response(JSON.stringify(Array.from(getGuidSet('favorites'))), { status: 200, headers: { 'Content-Type': 'application/json' } });
