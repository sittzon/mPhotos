import type { RequestHandler } from '@sveltejs/kit';
import fs from 'fs/promises';
import { createReadStream } from 'fs';
import { Readable } from 'stream';
import path from 'path';
import { findPhoto } from '$lib/server/library';
import { getStatEtag, isNotModified, mediaCacheHeaders, MEDIA_CACHE_CONTROL } from '$helpers/cachehelper';

const contentTypes: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.heic': 'image/heic',
    '.heif': 'image/heif',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
};

// RFC 6266 filename, with an ASCII fallback for old clients
const attachmentHeader = (name: string): string =>
    `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

// GET /api/photos/<guid>: the original file, unchanged. ?download=1 saves it under its own name.
export const GET: RequestHandler = async ({ request, params, url }) => {
    const photo = findPhoto(params.guid as string);
    if (!photo) return new Response('Not found', { status: 404 });
    try {
        const stat = await fs.stat(photo.location).catch(() => null);
        if (!stat) return new Response('Not found', { status: 404 });
        const etag = getStatEtag(stat);
        if (isNotModified(request.headers.get('if-none-match'), etag)) {
            return new Response(null, { status: 304, headers: { 'ETag': etag, 'Cache-Control': MEDIA_CACHE_CONTROL } });
        }
        const contentType = contentTypes[path.extname(photo.location).toLowerCase()] || 'application/octet-stream';
        // Stream the original instead of buffering it: full-resolution files can be
        // tens of megabytes and several concurrent viewers would otherwise pile up.
        const body = Readable.toWeb(createReadStream(photo.location)) as unknown as ReadableStream<Uint8Array>;
        const headers: Record<string, string> = {
            ...mediaCacheHeaders(contentType, etag),
            'Content-Length': stat.size.toString()
        };
        if (url.searchParams.get('download') === '1') headers['Content-Disposition'] = attachmentHeader(photo.name);
        return new Response(body, { status: 200, headers });
    } catch {
        return new Response('Not found', { status: 404 });
    }
};
