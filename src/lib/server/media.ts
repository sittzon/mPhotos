import fs from 'fs/promises';
import path from 'path';
import { env } from '$env/dynamic/private';
import sharp from 'sharp';
import heicConvert from 'heic-convert';
import { generateThumbnailBytes, generateVideoThumbnail, generateVideoLoopClip, writeAtomically } from '$helpers/imagehelper';
import type { PhotoServerModel } from '$api';

const thumbsDir = env.GENERATED_THUMBNAILS || '/thumbs';
const errorLogFilename = path.join(thumbsDir, env.ERRORS_FILE || 'errors.log');
const thumbnailSizeWidth = Number(env.THUMBNAIL_SIZE) || 300;
const mediumSizeWidth = Number(env.MEDIUM_SIZE) || 1200;
const videoExts = ['.mp4', '.mov'];

// Four concurrent sharp/ffmpeg jobs is enough to repair a library quickly without
// spawning hundreds of processes (and exhausting memory) on a large collection.
const REPAIR_CONCURRENCY = 4;

// An empty file is a leftover from an interrupted or failed job (older versions
// wrote straight to the final path), so it counts as missing and is regenerated.
const exists = (filename: string): Promise<boolean> =>
    fs.stat(filename).then(stat => stat.size > 0).catch(() => false);

const buildMediaDir = (guid: string): string =>
    path.join(thumbsDir, guid.substring(0, 2), guid.substring(2, 4));

// Temp files of jobs interrupted by a restart (see writeAtomically). Only checked
// when something is about to be (re)generated, which is when such leftovers exist.
async function removeStaleTempFiles(dir: string, guid: string): Promise<void> {
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
        if (name.startsWith(guid) && name.endsWith('.tmp')) {
            await fs.unlink(path.join(dir, name)).catch(() => { });
        }
    }
}

async function generateMediaNow(photoMeta: PhotoServerModel, force: boolean): Promise<void> {
    if (!photoMeta.width || !photoMeta.height) {
        throw new Error(`Cannot generate media without dimensions: ${photoMeta.location}`);
    }

    const ext = path.extname(photoMeta.location).toLowerCase();
    const isVideo = videoExts.includes(ext);
    const isHeic = ext === '.heic' || ext === '.heif';
    const dir = buildMediaDir(photoMeta.guid);
    await fs.mkdir(dir, { recursive: true });

    let cleanedTempFiles = false;
    const needs = async (filename: string): Promise<boolean> => {
        if (!force && await exists(filename)) return false;
        if (!cleanedTempFiles) {
            cleanedTempFiles = true;
            await removeStaleTempFiles(dir, photoMeta.guid);
        }
        return true;
    };

    const isLiveVideo = photoMeta.type === 'live-photo-video';
    // A linked Live Photo video uses the still image as its poster, so it only
    // needs the loop clip. Unlinked live videos still need their own poster.
    const needsPoster = !isLiveVideo || !photoMeta.referenceGuid;

    if (needsPoster) {
        const thumbPath = path.join(dir, photoMeta.guid + '.webp');
        if (await needs(thumbPath)) {
            const w = thumbnailSizeWidth;
            const h = Math.floor(photoMeta.height * (w / photoMeta.width));
            if (isVideo) {
                await generateVideoThumbnail(photoMeta.location, thumbPath, w, h);
            } else {
                await generateThumbnailBytes(photoMeta.location, w, h, thumbPath, 80, isHeic);
            }
        }

        const mediumPath = path.join(dir, photoMeta.guid + '-medium.webp');
        if (await needs(mediumPath)) {
            const w = Math.min(photoMeta.width, mediumSizeWidth);
            const h = Math.floor(photoMeta.height * (w / photoMeta.width));
            if (isVideo) {
                await generateVideoThumbnail(photoMeta.location, mediumPath, w, h, 1);
            } else {
                await generateThumbnailBytes(photoMeta.location, w, h, mediumPath, 99, isHeic);
            }
        }
    }

    if (isLiveVideo) {
        const loopPath = path.join(dir, photoMeta.guid + '-loop.mp4');
        if (await needs(loopPath)) {
            await generateVideoLoopClip(photoMeta.location, loopPath);
        }
    }
}

// Per-GUID chain so the watcher and the startup repair pass can never run two
// ffmpeg/sharp jobs writing the same output files at the same time.
const mediaLocks = new Map<string, Promise<void>>();

export function generateMedia(photoMeta: PhotoServerModel, options: { force?: boolean } = {}): Promise<void> {
    const force = options.force ?? false;
    const previous = mediaLocks.get(photoMeta.guid) ?? Promise.resolve();
    const promise = previous
        .catch(() => { })
        .then(() => generateMediaNow(photoMeta, force))
        .finally(() => {
            if (mediaLocks.get(photoMeta.guid) === promise) {
                mediaLocks.delete(photoMeta.guid);
            }
        });
    mediaLocks.set(photoMeta.guid, promise);
    return promise;
}

// Wait for an in-flight generation before deleting/replacing its output files.
export async function waitForMediaGeneration(guid: string): Promise<void> {
    await mediaLocks.get(guid)?.catch(() => { });
}

// Bounded background queue used to fill in thumbnails/medium images/loop clips
// that are missing for already-indexed photos (crashed first scan, cleared cache,
// changed size settings, etc.).
const repairQueue: PhotoServerModel[] = [];
const queuedGuids = new Set<string>();
let activeRepairs = 0;

function drainRepairQueue(): void {
    while (activeRepairs < REPAIR_CONCURRENCY && repairQueue.length > 0) {
        const photoMeta = repairQueue.shift() as PhotoServerModel;
        queuedGuids.delete(photoMeta.guid);
        activeRepairs++;

        generateMedia(photoMeta)
            .catch(async (e) => {
                const now = new Date().toISOString();
                const reason = e instanceof Error ? e.message : String(e);
                const message = reason.includes(photoMeta.location) ? reason : `${photoMeta.location}: ${reason}`;
                console.error(`[media] ${message}`);
                await fs.appendFile(errorLogFilename, `[${now}] [media] ${message}\n`).catch(() => { });
            })
            .finally(() => {
                activeRepairs--;
                drainRepairQueue();
            });
    }
}

// Queue media (re)generation for the given photos. Existing files are skipped,
// so this is safe to call on every startup.
export function scheduleMediaRepair(photos: PhotoServerModel[]): void {
    for (const photo of photos) {
        if (queuedGuids.has(photo.guid)) continue;
        queuedGuids.add(photo.guid);
        repairQueue.push(photo);
    }
    drainRepairQueue();
}


// Remove every generated file of a photo (thumbnail, medium, loop clip, size
// variants, converted full image, leftover temp files).
export async function removeMediaFiles(guid: string): Promise<void> {
    await waitForMediaGeneration(guid);
    const dir = buildMediaDir(guid);
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
        if (name.startsWith(guid)) await fs.unlink(path.join(dir, name)).catch(() => { });
    }
}

// Derived files made on first request (size variants, converted full images).
// Concurrent requests for the same file share one job.
const derivedJobs = new Map<string, Promise<string | null>>();

function derive(outPath: string, make: () => Promise<void>): Promise<string | null> {
    const running = derivedJobs.get(outPath);
    if (running) return running;
    const job = (async () => {
        if (await exists(outPath)) return outPath;
        await make();
        return outPath;
    })()
        .catch(async (e) => {
            const reason = e instanceof Error ? e.message : String(e);
            console.error(`[media] ${outPath}: ${reason}`);
            await fs.appendFile(errorLogFilename, `[${new Date().toISOString()}] [media] ${outPath}: ${reason}\n`).catch(() => { });
            return null;
        })
        .finally(() => derivedJobs.delete(outPath));
    derivedJobs.set(outPath, job);
    return job;
}

export const SMALL_THUMB_WIDTH = 160;
export const LARGE_THUMB_WIDTH = 640;

// Grid thumbnails in more than one size: small for dense grids, large for zoomed-in
// grids on big or high-density screens. Both are made from already generated media
// (cheap), so they are created lazily when first requested.
export async function getThumbVariant(guid: string, size: 's' | 'l'): Promise<string | null> {
    const dir = buildMediaDir(guid);
    const outPath = path.join(dir, `${guid}-${size}.webp`);
    const source = size === 's' ? path.join(dir, `${guid}.webp`) : path.join(dir, `${guid}-medium.webp`);
    if (!await exists(source)) return null;
    return derive(outPath, () => writeAtomically(outPath, tmp =>
        sharp(source)
            .resize({ width: size === 's' ? SMALL_THUMB_WIDTH : LARGE_THUMB_WIDTH, withoutEnlargement: true })
            .webp({ quality: size === 's' ? 70 : 82 })
            .toFile(tmp).then(() => undefined)));
}

// Full-resolution image the browser can display. JPEG/PNG originals are served as
// they are; HEIC (which only Safari can show) is converted to JPEG once and cached.
export async function getDisplayableFullImage(photo: PhotoServerModel): Promise<{ path: string; type: string } | null> {
    const ext = path.extname(photo.location).toLowerCase();
    if (ext !== '.heic' && ext !== '.heif') {
        return { path: photo.location, type: ext === '.png' ? 'image/png' : 'image/jpeg' };
    }
    const dir = buildMediaDir(photo.guid);
    await fs.mkdir(dir, { recursive: true });
    const outPath = path.join(dir, `${photo.guid}-full.jpg`);
    const result = await derive(outPath, async () => {
        const input = await fs.readFile(photo.location);
        const jpeg = await heicConvert({ buffer: input, format: 'JPEG', quality: 0.9 });
        await writeAtomically(outPath, tmp =>
            sharp(Buffer.from(jpeg)).rotate().jpeg({ quality: 88, mozjpeg: true }).toFile(tmp).then(() => undefined));
    });
    return result ? { path: result, type: 'image/jpeg' } : null;
}
