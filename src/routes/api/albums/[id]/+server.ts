import type { RequestHandler } from '@sveltejs/kit';
import { renameAlbum, deleteAlbum, cleanAlbumName } from '$lib/server/db';
import { getAlbums, loadPhotos } from '$lib/server/library';

const albumId = (id: string | undefined) => (id && /^\d+$/.test(id) ? Number(id) : null);

// PATCH /api/albums/<id>  {"name": "..."}: rename
export const PATCH: RequestHandler = async ({ params, request }) => {
    const id = albumId(params.id);
    const body = await request.json().catch(() => null) as { name?: unknown } | null;
    const name = cleanAlbumName(body?.name);
    if (id === null || !name) return new Response('Invalid request', { status: 400 });
    if (!renameAlbum(id, name)) return new Response('Album not found', { status: 404 });
    await loadPhotos();
    return new Response(JSON.stringify(getAlbums().find(a => a.id === id)), { headers: { 'Content-Type': 'application/json' } });
};

// DELETE /api/albums/<id>: delete the album (its photos stay in the library)
export const DELETE: RequestHandler = async ({ params }) => {
    const id = albumId(params.id);
    if (id === null) return new Response('Invalid request', { status: 400 });
    if (!deleteAlbum(id)) return new Response('Album not found', { status: 404 });
    return new Response(null, { status: 204 });
};
