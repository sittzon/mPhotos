import type { RequestHandler } from '@sveltejs/kit';
import fs from 'fs/promises';
import { createReadStream } from 'fs';
import path from 'path';
import { Zip, ZipPassThrough } from 'fflate';
import { pendingDownloads } from '$lib/server/downloads';
import { findPhoto } from '$lib/server/library';
import type { PhotoServerModel } from '$api';

// The zip writer has no Zip64 support: keep well inside the classic zip limits.
const MAX_TOTAL_BYTES = 3.5 * 1024 * 1024 * 1024;
const MAX_FILES = 10000;

// GET /api/download/<id>: the selection registered by POST /api/download, as one
// zip of the originals, without recompressing (photos and videos are already
// compressed). Live Photos include their video.
export const GET: RequestHandler = async ({ params }) => {
    const pending = pendingDownloads.get(params.id as string);
    if (!pending || pending.expires < Date.now()) return new Response('Download expired, try again', { status: 404 });
    const guids = pending.guids;

    const files: { photo: PhotoServerModel; size: number }[] = [];
    const seen = new Set<string>();
    const add = async (guid: string | null) => {
        if (!guid || seen.has(guid)) return;
        seen.add(guid);
        const photo = findPhoto(guid);
        if (!photo) return;
        const stat = await fs.stat(photo.location).catch(() => null);
        if (stat) files.push({ photo, size: stat.size });
    };
    for (const guid of guids) {
        const photo = findPhoto(guid);
        await add(guid);
        await add(photo?.sidecarGuid ?? null);
    }
    if (files.length === 0) return new Response('Nothing to download', { status: 400 });
    const total = files.reduce((sum, f) => sum + f.size, 0);
    if (files.length > MAX_FILES || total > MAX_TOTAL_BYTES) {
        return new Response('Selection too large for one download (max 3.5 GB); select fewer photos', { status: 413 });
    }

    // Unique names inside the zip
    const used = new Map<string, number>();
    const zipName = (name: string) => {
        const n = used.get(name.toLowerCase()) ?? 0;
        used.set(name.toLowerCase(), n + 1);
        if (n === 0) return name;
        const ext = path.extname(name);
        return `${name.slice(0, name.length - ext.length)} (${n})${ext}`;
    };

    async function* entries() {
        for (const { photo } of files) {
            const entry = new ZipPassThrough(zipName(photo.name));
            yield { entry, chunk: null as Uint8Array | null, final: false };
            for await (const chunk of createReadStream(photo.location)) {
                yield { entry, chunk: chunk as Uint8Array, final: false };
            }
            yield { entry, chunk: new Uint8Array(0), final: true };
        }
    }

    const iterator = entries();
    let zip: Zip;
    let started: ZipPassThrough | null = null;
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            zip = new Zip((err, data, final) => {
                if (err) { controller.error(err); return; }
                controller.enqueue(data);
                if (final) controller.close();
            });
        },
        // Pull-based: the next file chunk is read only when the client has taken the
        // previous one, so a slow download never buffers the selection in memory.
        async pull(controller) {
            const size = controller.desiredSize ?? 1;
            do {
                const next = await iterator.next();
                if (next.done) { zip.end(); return; }
                const { entry, chunk, final } = next.value;
                if (started !== entry) { zip.add(entry); started = entry; }
                if (chunk) entry.push(chunk, final);
            } while ((controller.desiredSize ?? 0) >= size);
        },
        cancel() { iterator.return(undefined); }
    }, { highWaterMark: 4 });

    const stamp = new Date().toISOString().substring(0, 10);
    const fileName = pending.name ? `${pending.name}.zip` : `mPhotos ${stamp} (${guids.length}).zip`;
    // ASCII fallback plus the UTF-8 name (album names may contain å, ä, ö, ...)
    const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    return new Response(body, {
        headers: {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
        }
    });
};
