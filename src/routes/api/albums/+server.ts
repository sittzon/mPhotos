import type { RequestHandler } from '@sveltejs/kit';
import { isGuid } from '$helpers/filehelper';
import { createAlbum, cleanAlbumName } from '$lib/server/db';
import { getAlbums, loadPhotos } from '$lib/server/library';

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// GET /api/albums: all albums, newest first, with photo count and cover photo
export const GET: RequestHandler = async () => {
    await loadPhotos();
    return json(getAlbums());
};

// POST /api/albums  {"name": "...", "guids": [...]}: create an album, optionally
// with photos already in it. Returns the new album.
export const POST: RequestHandler = async ({ request }) => {
    const body = await request.json().catch(() => null) as { name?: unknown; guids?: unknown } | null;
    const name = cleanAlbumName(body?.name);
    if (!name) return new Response('An album needs a name', { status: 400 });
    const guids = Array.isArray(body?.guids) ? (body!.guids as unknown[]).filter(isGuid) : [];
    await loadPhotos();
    const row = createAlbum(name, guids);
    return json(getAlbums().find(a => a.id === row.id), 201);
};
