import type { RequestHandler } from '@sveltejs/kit';
import { getGuidSet } from '$lib/server/db';

// GET /api/trash: all guids
export const GET: RequestHandler = async () =>
    new Response(JSON.stringify(Array.from(getGuidSet('trash'))), { status: 200, headers: { 'Content-Type': 'application/json' } });
