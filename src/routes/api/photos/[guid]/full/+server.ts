import type { RequestHandler } from '@sveltejs/kit';
import fs from 'fs/promises';
import { createReadStream } from 'fs';
import { Readable } from 'stream';
import { findPhoto } from '$lib/server/library';
import { getDisplayableFullImage } from '$lib/server/media';
import { getStatEtag, isNotModified, mediaCacheHeaders, MEDIA_CACHE_CONTROL } from '$helpers/cachehelper';

// GET /api/photos/<guid>/full: full-resolution image any browser can display
// (HEIC converted to JPEG). Used when zooming in on a photo.
export const GET: RequestHandler = async ({ request, params }) => {
    const photo = findPhoto(params.guid as string);
    if (!photo || photo.type !== 'photo') return new Response('Not found', { status: 404 });
    const full = await getDisplayableFullImage(photo);
    if (!full) return new Response('Could not convert image', { status: 500 });
    const stat = await fs.stat(full.path).catch(() => null);
    if (!stat) return new Response('Not found', { status: 404 });
    const etag = getStatEtag(stat);
    if (isNotModified(request.headers.get('if-none-match'), etag)) {
        return new Response(null, { status: 304, headers: { 'ETag': etag, 'Cache-Control': MEDIA_CACHE_CONTROL } });
    }
    const body = Readable.toWeb(createReadStream(full.path)) as unknown as ReadableStream<Uint8Array>;
    return new Response(body, {
        status: 200,
        headers: { ...mediaCacheHeaders(full.type, etag), 'Content-Length': stat.size.toString() }
    });
};
