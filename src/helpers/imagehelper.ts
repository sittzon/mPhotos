import sharp from 'sharp';
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import heicConvert from "heic-convert";
import { ExifTool } from "exiftool-vendored";
import os from "os";

const cpuCount = os.cpus()?.length || 1;
// Tuning strategy: use at most CPUs or a fraction.
// If you expect many concurrent requests, increase; otherwise keep small to save memory.
const DEFAULT_MAX_PROCS = Math.max(1, Math.min(cpuCount, Number(process.env.EXIF_MAX_PROCS || cpuCount)));

// Create a single ExifTool manager. It will internally spawn up to `maxProcs` child exiftool processes.
let exiftool = new ExifTool({ maxProcs: DEFAULT_MAX_PROCS });

// Graceful shutdown: ensure child processes are closed when node exits.
// Use beforeExit/exit/SIGINT/SIGTERM to be safe in different environments.
export const shutdownExifTool = async () => {
  try {
    // `end()` is idempotent and returns a Promise that resolves when children are closed
    await exiftool.end();
    console.info("exiftool: ended");
  } catch (err) {
    console.error("exiftool: error during shutdown", err);
  }
};

process.once("beforeExit", shutdownExifTool);
process.once("SIGINT", async () => { await shutdownExifTool(); process.exit(0); });
process.once("SIGTERM", async () => { await shutdownExifTool(); process.exit(0); });


// Get image or video dimensions
export async function getImageDimensions(input: Buffer | string, extension?: string): Promise<[number, number]> {
    // If input is a file path, use extension or infer from path
    let ext = extension;
    let filePath: string | undefined;
    let buffer: Buffer | undefined;
    if (typeof input === 'string') {
        filePath = input;
        ext = ext || filePath.split('.').pop()?.toLowerCase();
    } else {
        buffer = input;
        // If extension is not provided, default to image
    }

    // Supported video extensions
    const videoExts = ['mp4', 'mov'];
    if (ext && videoExts.includes(ext)) {
        if (!filePath) throw new Error('Video dimension extraction requires file path');
        return await getVideoDimensions(filePath);
    }
    // Otherwise, treat as image. sharp reads only the header when given a path.
    const source = buffer ?? filePath;
    if (!source) {
        throw new Error('No buffer or file path provided for image dimension extraction');
    }
    // metadata() reports the stored (unrotated) size; thumbnails are auto-rotated
    // by EXIF orientation, so report the displayed size (portrait photos from
    // cameras/phones are usually stored landscape with orientation 6 or 8).
    const meta = await sharp(source).metadata();
    if (meta.autoOrient) return [meta.autoOrient.width, meta.autoOrient.height];
    const swap = (meta.orientation ?? 1) >= 5;
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    return swap ? [height, width] : [width, height];
}

// Helper to get video dimensions using ffprobe. Returns the displayed size:
// phones record portrait video as landscape frames plus a 90/270 degree
// rotation, which ffmpeg applies when extracting posters and loop clips.
export async function getVideoDimensions(filePath: string): Promise<[number, number]> {
    return new Promise((resolve, reject) => {
        const ffprobe = spawn('ffprobe', [
            '-v', 'error',
            '-select_streams', 'v:0',
            '-show_entries', 'stream=width,height:stream_side_data=rotation:stream_tags=rotate',
            '-of', 'json',
            filePath
        ], { stdio: ['ignore', 'pipe', 'ignore'] });
        let output = '';
        ffprobe.stdout.on('data', (data) => {
            output += data.toString();
        });
        ffprobe.on('close', () => {
            try {
                const stream = JSON.parse(output).streams?.[0];
                const width = Number(stream?.width);
                const height = Number(stream?.height);
                if (!width || !height) throw new Error('missing width/height');
                const sideRotation = stream.side_data_list?.find((d: { rotation?: number }) => d.rotation != null)?.rotation;
                const rotation = Number(sideRotation ?? stream.tags?.rotate ?? 0);
                const quarterTurn = Math.abs(Math.round(rotation)) % 180 === 90;
                resolve(quarterTurn ? [height, width] : [width, height]);
            } catch {
                reject(new Error('Could not get video dimensions'));
            }
        });
        ffprobe.on('error', (err) => {
            reject(err);
        });
    });
}

// Helper to get video duration using ffprobe
export async function getVideoDuration(filePath: string): Promise<number> {
    return new Promise((resolve, reject) => {
        const ffprobe = spawn('ffprobe', [
            '-v', 'error',
            '-show_entries', 'format=duration',
            '-of', 'default=noprint_wrappers=1:nokey=1',
            filePath
        ]);
        let output = '';
        ffprobe.stdout.on('data', (data) => {
            output += data.toString();
        });
        ffprobe.stderr.on('data', (data) => {
            // Ignore ffprobe errors for missing metadata
        });
        ffprobe.on('close', (code) => {
            const duration = parseFloat(output.trim());
            if (!isNaN(duration)) {
                resolve(duration);
            } else {
                reject(new Error('Could not get video duration'));
            }
        });
        ffprobe.on('error', (err) => {
            reject(err);
        });
    });
}

// Helper to get video creation date using ffprobe.
// iPhone videos carry com.apple.quicktime.creationdate: the local capture time
// with offset (kept by trimmed/edited copies), which matches photo EXIF dates.
// creation_time is UTC by spec, but many cameras write local time there, so it
// is used as-is when it is the only date available.
export async function getVideoDateTaken(filePath: string): Promise<string | null> {
    return new Promise((resolve, reject) => {
        const ffprobe = spawn('ffprobe', [
            '-v', 'error',
            '-show_entries', 'format_tags=com.apple.quicktime.creationdate,creation_time:stream_tags=creation_time',
            '-of', 'json',
            filePath
        ], { stdio: ['ignore', 'pipe', 'ignore'] });
        let output = '';
        ffprobe.stdout.on('data', (data) => {
            output += data.toString();
        });
        ffprobe.on('close', () => {
            let candidates: unknown[] = [];
            try {
                const parsed = JSON.parse(output);
                const formatTags = parsed.format?.tags ?? {};
                candidates = [
                    formatTags['com.apple.quicktime.creationdate'],
                    formatTags.creation_time,
                    ...(parsed.streams ?? []).map((st: { tags?: Record<string, string> }) => st.tags?.creation_time)
                ];
            } catch {
                // No usable output: fall through to "no date".
            }
            for (const value of candidates) {
                // e.g. 2019-02-28T07:25:51+0100 or 2023-04-11T10:34:30.000000Z -> 2019-02-28 07:25:51
                const match = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/.exec(value) : null;
                if (match) {
                    resolve(`${match[1]} ${match[2]}`);
                    return;
                }
            }
            resolve('error-no-date-found');
        });
        ffprobe.on('error', (err) => {
            reject(err);
        });
    });
}

export async function getDateTakenFromPath(imagePath: string): Promise<string | null> {
    // Check file extension to determine if it's a video
    const ext = imagePath.split('.').pop()?.toLowerCase();
    const videoExts = ['mp4', 'mov'];
    if (ext && videoExts.includes(ext)) {
        // Use ffprobe for video files
        try {
            const videoDate = await getVideoDateTaken(imagePath);
            return videoDate;
        } catch (error) {
            console.log('Error reading video date with ffprobe:', error, imagePath);
            return 'error-no-date-found';
        }
    }
    // Otherwise, treat as image and use EXIF
    try {
        if (!exiftool) exiftool = new ExifTool({ maxProcs: DEFAULT_MAX_PROCS });
        const tags = await exiftool.read(imagePath);
        // example: "2218:09:22 02:32:14"
        const dt = tags.DateTimeOriginal;

        //Skip if no valid dateTimeOriginal found
        if (!dt) {
            console.log(`No DateTimeOriginal tag found for ${imagePath}`);
            return 'error-no-date-found';
        }

        let dateTaken: string;
        if (typeof dt === 'string') {
            // Convert to "YYYY-MM-DD HH:MM:SS"
            dateTaken = dt.replace(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/, '$1-$2-$3 $4:$5:$6');
        } else if (dt && typeof dt === 'object' && typeof (dt as any).toISOString === 'function') {
            // ExifDateTime object from exiftool-vendored
            dateTaken = (dt as any).toISOString().replace('T', ' ').substring(0, 19);
        } else {
            return 'error-no-date-found';
        }
        return dateTaken;
    } catch (error) {
        console.log('Error reading EXIF data with ExifTool:', error, imagePath);
        return 'error-no-date-found';
    }
}

// SHA-256 string to hash
export function getHashString(str: string): string {
    return crypto.createHash('sha256').update(str).digest('hex');
}

const HASH_CHUNK_SIZE = 512 * 1024;
export async function getFileContentHash(filePath: string): Promise<string> {
    const hash = crypto.createHash('sha256');
    const fileHandle = await fs.open(filePath, 'r');
    try {
        const { buffer } = await fileHandle.read(Buffer.alloc(HASH_CHUNK_SIZE), 0, HASH_CHUNK_SIZE, 0);
        hash.update(buffer);
    } finally {
        await fileHandle.close();
    }
    return hash.digest('hex');
}

// Write generated media to a temp file next to the target and rename it into
// place, so a failed or interrupted job (crash, redeploy) never leaves a partial
// or empty file behind that the startup repair would then treat as complete.
export async function writeAtomically(outPath: string, write: (tmpPath: string) => Promise<unknown>): Promise<void> {
    const tmpPath = `${outPath}.${crypto.randomUUID()}.tmp`;
    try {
        await write(tmpPath);
        const stat = await fs.stat(tmpPath);
        if (stat.size === 0) throw new Error('generated file is empty');
        await fs.rename(tmpPath, outPath);
    } catch (e) {
        await fs.unlink(tmpPath).catch(() => { });
        throw e;
    }
}

// Resize and save as webp
export async function generateThumbnailBytes(imagePath: string, w: number, h: number, outPath: string, quality = 80, isHeic: boolean = false): Promise<void> {
    try {
        let sharpBuffer: sharp.Sharp;
        const inputBuffer = await fs.readFile(imagePath);
        if (isHeic) {
            const outputBuffer = await heicConvert({
                buffer: inputBuffer, // the HEIC file buffer
                format: 'JPEG',      // output format
                quality: 1           // the jpeg compression quality, between 0 and 1
            });
            sharpBuffer = await sharp(outputBuffer).rotate(); // Auto-rotate based on EXIF
        }
        else {
            sharpBuffer = await sharp(inputBuffer).rotate() // Auto-rotate based on EXIF
        }

        const webFile = sharpBuffer
            .resize(w, h, { fit: 'inside' })
            .webp({ quality });
        // The format is set by .webp(), not by the temp file's extension.
        await writeAtomically(outPath, tmpPath => webFile.toFile(tmpPath));
    } catch (e) {
        // libvips messages can span several lines; keep one errors-file entry per line.
        const reason = (e instanceof Error ? e.message : String(e)).trim().replace(/\s*\n\s*/g, ' | ');
        let fileInfo = '';
        try {
            const stat = await fs.stat(imagePath);
            fileInfo = ` size=${stat.size} mtime=${stat.mtime.toISOString()}`;
        } catch {
            // The source may have been removed while we were reading it.
        }
        // Rethrow so the caller (repair queue or file watcher) logs it to the console
        // and the errors file, like failed video thumbnails.
        throw new Error(`Image thumbnail generation failed for ${imagePath}${fileInfo} -> ${outPath}: ${reason}`);
    }
}

// Generate a thumbnail from a video file using ffmpeg
export async function generateVideoThumbnail(videoPath: string, outPath: string, w: number, h: number, timeSeconds = 1): Promise<void> {
    const fail = (e: unknown): Error => {
        const reason = e instanceof Error ? e.message : String(e);
        return new Error(`Video thumbnail generation failed for ${videoPath} -> ${outPath}: ${reason}`);
    };

    let duration: number;
    try {
        duration = await getVideoDuration(videoPath);
    } catch (e) {
        throw fail(e);
    }
    timeSeconds = Math.min(timeSeconds, Math.max(0, duration - 0.5));

    const tmpFile = path.join(os.tmpdir(), `${crypto.randomUUID()}.png`);

    await new Promise<void>((resolve, reject) => {
        // stdio ignored: nothing reads ffmpeg's output, and an unread pipe can fill
        // up and stall the process.
        const ffmpeg = spawn('ffmpeg', [
            '-nostdin',
            '-ss', String(timeSeconds),
            '-i', videoPath,
            '-frames:v', '1',
            tmpFile
        ], { stdio: 'ignore' });

        ffmpeg.on('close', async (code) => {
            if (code === 0) {
                try {
                    const exists = await fs.stat(tmpFile).then(() => true).catch(() => false);
                    if (!exists) {
                        reject(fail(new Error('ffmpeg exited 0 but no frame was produced')));
                        return;
                    }
                    await writeAtomically(outPath, tmpPath => sharp(tmpFile)
                        .resize(w, h, { fit: 'inside' })
                        .webp({ quality: 90 })
                        .toFile(tmpPath));
                    await fs.unlink(tmpFile);
                    resolve();
                } catch (err) {
                    await fs.unlink(tmpFile).catch(() => {});
                    reject(fail(err));
                }
            } else {
                await fs.unlink(tmpFile).catch(() => {});
                reject(fail(new Error(`ffmpeg exited with code ${code}`)));
            }
        });

        ffmpeg.on('error', async (err) => {
            await fs.unlink(tmpFile).catch(() => {});
            reject(fail(err));
        });
    });
}

// Generate a low-res loop clip for grid display (360px wide, no audio)
export async function generateVideoLoopClip(videoPath: string, outPath: string): Promise<void> {
    const fail = (e: unknown): Error => {
        const reason = e instanceof Error ? e.message : String(e);
        return new Error(`Video loop generation failed for ${videoPath} -> ${outPath}: ${reason}`);
    };

    try {
        await writeAtomically(outPath, tmpPath => new Promise<void>((resolve, reject) => {
            const ffmpeg = spawn('ffmpeg', [
                '-nostdin',
                '-i', videoPath,
                '-vf', 'scale=240:-2',
                '-c:v', 'libx264',
                '-crf', '30',
                '-preset', 'ultrafast',
                '-an',
                '-movflags', '+faststart',
                // The temp name has no .mp4 extension, so name the muxer explicitly.
                '-f', 'mp4',
                tmpPath
            ], { stdio: 'ignore' });
            ffmpeg.on('close', (code) => {
                if (code === 0) {
                    resolve();
                } else {
                    reject(new Error(`ffmpeg exited with code ${code}`));
                }
            });
            ffmpeg.on('error', reject);
        }));
    } catch (e) {
        throw fail(e);
    }
}

export interface ExifExtras {
    lat: number | null;
    lon: number | null;
    make: string | null;
    model: string | null;
    lens: string | null;
}

const toCoordinate = (value: unknown, ref: unknown, negativeRef: string): number | null => {
    const n = typeof value === 'number' ? value : typeof value === 'string' ? parseFloat(value) : NaN;
    if (!Number.isFinite(n)) return null;
    const r = typeof ref === 'string' ? ref.trim().toUpperCase() : '';
    return n > 0 && r.startsWith(negativeRef) ? -n : n;
};

const tagString = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value.trim() : null;

// Location and camera of a photo or video, for the map and camera filter.
export async function readExifExtras(filePath: string): Promise<ExifExtras> {
    if (!exiftool) exiftool = new ExifTool({ maxProcs: DEFAULT_MAX_PROCS });
    const tags = await exiftool.read(filePath) as Record<string, unknown>;
    let lat = toCoordinate(tags.GPSLatitude, tags.GPSLatitudeRef, 'S');
    let lon = toCoordinate(tags.GPSLongitude, tags.GPSLongitudeRef, 'W');
    // 0,0 is what some cameras write when they have no fix
    if (lat === 0 && lon === 0) { lat = null; lon = null; }
    if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) { lat = null; lon = null; }
    return {
        lat,
        lon,
        make: tagString(tags.Make),
        model: tagString(tags.Model),
        lens: tagString(tags.LensModel) ?? tagString(tags.Lens)
    };
}
