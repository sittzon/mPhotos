import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { rgbaToThumbHash } from 'thumbhash';
import { env } from '$env/dynamic/private';
import { readExifExtras } from '$helpers/imagehelper';
import { getExtrasMap, saveExtras, type PhotoExtras } from '$lib/server/db';
import { memoryCache } from '$helpers/memorycache';
import { photosMetaCacheKey } from '$helpers/filehelper';
import type { PhotoServerModel } from '$api';

// Background job that fills in per-photo extras:
//  - a ThumbHash (about 25 bytes) of the thumbnail, used as a blurred placeholder
//  - GPS position and camera/lens, used by the map and the camera filter
// It works through photos that are missing either, a few at a time, and saves in
// batches. Photos whose thumbnail does not exist yet are retried on a later pass.

const thumbsDir = env.GENERATED_THUMBNAILS || '/thumbs';
const CONCURRENCY = 3;
const SAVE_EVERY = 100;
const RETRY_MS = 10 * 60 * 1000;

let running = false;
let rerunRequested = false;
let retryTimer: NodeJS.Timeout | null = null;

const thumbPath = (guid: string) => path.join(thumbsDir, guid.substring(0, 2), guid.substring(2, 4), guid + '.webp');

async function computeThumbhash(guid: string): Promise<string | null> {
    const file = thumbPath(guid);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat || stat.size === 0) return null;
    const { data, info } = await sharp(file)
        .resize(100, 100, { fit: 'inside' })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    const hash = rgbaToThumbHash(info.width, info.height, data);
    return Buffer.from(hash).toString('base64');
}

async function processPhoto(photo: PhotoServerModel, current: PhotoExtras | undefined): Promise<PhotoExtras> {
    const next: PhotoExtras = current ? { ...current } : {
        guid: photo.guid, thumbhash: null, lat: null, lon: null, make: null, model: null, lens: null, hashDone: 0, exifDone: 0
    };
    if (!next.hashDone) {
        try {
            const hash = await computeThumbhash(photo.guid);
            if (hash) {
                next.thumbhash = hash;
                next.hashDone = 1;
            }
        } catch {
            next.hashDone = 1; // unreadable thumbnail: do not retry forever
        }
    }
    if (!next.exifDone) {
        try {
            Object.assign(next, await readExifExtras(photo.location));
        } catch {
            // no readable metadata; leave empty
        }
        next.exifDone = 1;
    }
    return next;
}

async function run(): Promise<void> {
    const photos: PhotoServerModel[] = memoryCache[photosMetaCacheKey] || [];
    const extras = getExtrasMap();
    // Linked Live Photo videos use their still image's extras.
    const todo = photos.filter(p => {
        if (p.type === 'live-photo-video' && p.referenceGuid) return false;
        const e = extras.get(p.guid);
        return !e || !e.hashDone || !e.exifDone;
    });
    if (todo.length === 0) return;
    console.log(`[extras] Filling in placeholders, location and camera for ${todo.length} photos`);

    let pending: PhotoExtras[] = [];
    let next = 0;
    let done = 0;
    const worker = async () => {
        while (next < todo.length) {
            const photo = todo[next++];
            const result = await processPhoto(photo, extras.get(photo.guid));
            pending.push(result);
            done++;
            if (pending.length >= SAVE_EVERY) {
                saveExtras(pending);
                pending = [];
                if (done % 1000 < SAVE_EVERY) console.log(`[extras] ${done}/${todo.length}`);
            }
        }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    saveExtras(pending);
    console.log(`[extras] Done (${done} photos)`);
}

// Start (or queue another pass of) the extras job.
export function scheduleExtras(): void {
    if (running) {
        rerunRequested = true;
        return;
    }
    running = true;
    run()
        .catch(e => console.error('[extras] Failed:', e))
        .finally(() => {
            running = false;
            if (rerunRequested) {
                rerunRequested = false;
                scheduleExtras();
                return;
            }
            // Thumbnails still being generated get their placeholder on a later pass.
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = setTimeout(scheduleExtras, RETRY_MS);
        });
}
