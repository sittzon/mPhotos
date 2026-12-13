import type { RequestHandler } from '@sveltejs/kit';
import { isGuid } from '$helpers/filehelper';
import { updateAlbumPhotos } from '$lib/server/db';

const guidList = (value: unknown): string[] => (Array.isArray(value) ? value.filter(isGuid) : []);

// POST /api/albums/<id>/photos  {"add": [...], "remove": [...]}
export const POST: RequestHandler = async ({ params, request }) => {
    const id = params.id && /^\d+$/.test(params.id) ? Number(params.id) : null;
    const body = await request.json().catch(() => null) as { add?: unknown; remove?: unknown } | null;
    const add = guidList(body?.add);
    const remove = guidList(body?.remove);
    if (id === null || (add.length === 0 && remove.length === 0)) return new Response('Invalid request', { status: 400 });
    if (!updateAlbumPhotos(id, add, remove)) return new Response('Album not found', { status: 404 });
    return new Response(JSON.stringify({ added: add.length, removed: remove.length }), { headers: { 'Content-Type': 'application/json' } });
};
