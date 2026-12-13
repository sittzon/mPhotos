import type { RequestHandler } from '@sveltejs/kit';
import { randomUUID } from 'crypto';
import { isGuid } from '$helpers/filehelper';
import { pendingDownloads } from '$lib/server/downloads';
import { getAlbumRow } from '$lib/server/db';
import { getView, loadPhotos } from '$lib/server/library';

// POST /api/download  {"guids": [...]}  ->  {"url": "/api/download/<id>"}
// Registers a selection for download. The browser then opens the returned URL,
// so it handles the (possibly large) zip download itself. Two steps because a
// plain form post would be refused as cross-site when no ORIGIN is configured.
//   or {"album": <id>} for a whole album (its photos, not trashed ones, newest first)
export const POST: RequestHandler = async ({ request }) => {
    const body = await request.json().catch(() => null) as { guids?: unknown; album?: unknown } | null;
    let guids = Array.isArray(body?.guids) ? (body!.guids as unknown[]).filter(isGuid) : [];
    let name: string | undefined;
    if (typeof body?.album === 'number') {
        const album = getAlbumRow(body.album);
        if (!album) return new Response('Album not found', { status: 404 });
        await loadPhotos();
        guids = getView({ order: 'desc', trash: 'hide', fav: false, types: [], camera: null, bbox: null, album: album.id })
            .list.map(p => p.guid);
        name = album.name.replace(/[\\/:*?"<>|]/g, '_');
    }
    if (guids.length === 0) return new Response('Nothing to download', { status: 400 });
    const id = randomUUID();
    pendingDownloads.set(id, { guids, expires: Date.now() + 10 * 60 * 1000, name });
    for (const [key, value] of pendingDownloads) if (value.expires < Date.now()) pendingDownloads.delete(key);
    return new Response(JSON.stringify({ url: `/api/download/${id}` }), { headers: { 'Content-Type': 'application/json' } });
};
