import fs from 'fs/promises';
import path from 'path';
import { env } from '$env/dynamic/private';
import type { AlbumModel, DateIndexEntry, PhotoModel, PhotoServerModel } from '$api';
import { getImageDimensions, getVideoDimensions, getVideoDuration, getHashString, getDateTakenFromPath } from '$helpers/imagehelper';
import { getFileInfosRecursively, photosMetaCacheKey, photosVersionKey, photosLoadedKey, withIngestionLock, normalizeLivePhotoLinks } from '$helpers/filehelper';
import { memoryCache } from '$helpers/memorycache';
import { scheduleMediaRepair, removeMediaFiles } from '$lib/server/media';
import { loadPhotosFromDb, savePhotos, deleteExtras, getGuidSet, getExtrasMap, cameraName, versions, listAlbumRows, getAlbumGuids } from '$lib/server/db';
import { scheduleExtras } from '$lib/server/extras';

const originalsDir = env.ORIGINAL_PHOTOS || '/originals';
const thumbsDir = env.GENERATED_THUMBNAILS || '/thumbs';
const errorLogFilename = path.join(thumbsDir, env.ERRORS_FILE || 'errors.log');
const videoExts = ['.mp4', '.mov'];
const imageExts = ['.jpg', '.jpeg', '.heic', '.heif', '.png'];

// guid -> photo, rebuilt whenever the photo list is replaced
let guidIndex = new Map<string, PhotoServerModel>();

// Replace the in-memory photo list (after indexing or a watcher batch).
export function setPhotos(photos: PhotoServerModel[]): void {
    memoryCache[photosMetaCacheKey] = photos;
    memoryCache[photosVersionKey] = (memoryCache[photosVersionKey] || 0) + 1;
    guidIndex = new Map(photos.map(p => [p.guid, p]));
}

export function getPhotos(): PhotoServerModel[] {
    return memoryCache[photosMetaCacheKey] || [];
}

export function findPhoto(guid: string): PhotoServerModel | undefined {
    const photos = getPhotos();
    if (guidIndex.size !== photos.length) guidIndex = new Map(photos.map(p => [p.guid, p]));
    return guidIndex.get(guid);
}

// Load photos, indexing any new/changed files. Concurrent callers share one run,
// and the run takes the shared ingestion lock so the watcher cannot interleave a
// metadata write while the initial scan is still building its array.
let loadPhotosPromise: Promise<void> | null = null;

export const loadPhotos = async (): Promise<void> => {
    if (memoryCache[photosLoadedKey]) return;
    if (loadPhotosPromise) return loadPhotosPromise;

    loadPhotosPromise = withIngestionLock(loadPhotosInternal).finally(() => {
        loadPhotosPromise = null;
    });
    return loadPhotosPromise;
};

const loadPhotosInternal = async (): Promise<void> => {
    if (memoryCache[photosLoadedKey]) return;

    // Check if originalsDir directory exists
    try {
        await fs.stat(originalsDir);
    } catch {
        console.error('Original photos directory ' + originalsDir + ' does not exist');
        return;
    }

    // Create thumbs dir if not exists
    await fs.mkdir(thumbsDir, { recursive: true });

    // First, get all original photo and video files
    let originalPhotos = await getFileInfosRecursively(originalsDir);
    originalPhotos = originalPhotos.filter(x =>
        imageExts.includes(x.extension)
        || videoExts.includes(x.extension)
    );

    let photoMetadata: PhotoServerModel[] = [];
    let metaExists = false;

    // The watcher may already have loaded (and updated) metadata while this first
    // request was on its way in. Reuse that instead of reading the database again.
    const cachedPhotos = memoryCache[photosMetaCacheKey];
    if (Array.isArray(cachedPhotos) && cachedPhotos.length > 0) {
        photoMetadata = [...(cachedPhotos as PhotoServerModel[])];
    } else {
        photoMetadata = loadPhotosFromDb();
    }
    metaExists = photoMetadata.length > 0;
    normalizeLivePhotoLinks(photoMetadata);

    const originalPhotosLocs = originalPhotos.map(x => x.fullName);
    const originalPhotosLocSet = new Set(originalPhotosLocs);
    const photoMetadataLocSet = new Set(photoMetadata.map(x => x.location));

    const photoLocsToIndex = originalPhotosLocs.filter(loc => !photoMetadataLocSet.has(loc));
    const photosToRemove = photoMetadata.filter(x => !originalPhotosLocSet.has(x.location));

    if (metaExists) {
        console.log(`Syncing photos/videos with metadata file...`);
    }

    if (photosToRemove.length > 0) {
        console.log(`Removing metadata and thumbnails for ${photosToRemove.length} photos/videos`);
        const removeSet = new Set(photosToRemove.map(x => x.location));
        photoMetadata = photoMetadata.filter(x => !removeSet.has(x.location));

        for (const removed of photosToRemove) {
            await removeMediaFiles(removed.guid);
        }
        deleteExtras(photosToRemove.map(x => x.guid));
    }

    if (metaExists) {
        console.log(`Indexing ${photoLocsToIndex.length} new photos/videos`);
    }

    const photoLocsToIndexSet = new Set(photoLocsToIndex);
    const photosToIndex = originalPhotos.filter(x => photoLocsToIndexSet.has(x.fullName));

    // Order by photos first, videos second. This is important for Live Photo
    // detection: the still image must already be in photoMetadata when its video
    // is indexed (the user may add a photo and its .MOV in the same scan).
    photosToIndex.sort((a, b) => {
        const aIsVideo = videoExts.includes(a.extension);
        const bIsVideo = videoExts.includes(b.extension);
        if (aIsVideo && !bIsVideo) return 1;
        if (!aIsVideo && bIsVideo) return -1;
        return 0;
    });

    let i = 0;
    for (const fileInfo of photosToIndex) {
        console.debug(`Indexing: ${fileInfo.fullName}`);
        try {
            let width: number = 0;
            let height: number = 0;
            let dateTaken: string = 'unknown';
            let type: 'photo' | 'video' | 'short-video' | 'live-photo-video' = 'photo';
            let lengthSeconds: number | null = null;
            let referenceGuid: string | null = null;
            const guid = getHashString(fileInfo.fullName);
            const isVideo = videoExts.includes(fileInfo.extension);

            if (isVideo) {
                [width, height] = await getVideoDimensions(fileInfo.fullName);
                lengthSeconds = await getVideoDuration(fileInfo.fullName);

                // Check if this is a live photo video by looking for a same-named
                // photo file in the same folder (case-insensitive).
                if (lengthSeconds < 6) {
                    const fileInfoWithoutExt = fileInfo.fullName.substring(0, fileInfo.fullName.lastIndexOf('.'));
                    for (const imgExt of imageExts) {
                        const sidecarPath = fileInfoWithoutExt + imgExt;
                        const referencePhoto = photoMetadata.find(x => x.location.toLowerCase() === sidecarPath.toLowerCase());
                        if (referencePhoto) {
                            console.info(`Reference live photo found: ${sidecarPath}`);
                            type = 'live-photo-video';
                            // Use date from reference photo
                            dateTaken = referencePhoto.dateTaken;
                            referenceGuid = referencePhoto.guid;
                            // Set the reference photo's sidecarGuid to this live photo video file
                            referencePhoto.sidecarGuid = guid;
                            break;
                        }
                    }
                }

                // Not marked as live photo above
                if (type === 'photo') {
                    dateTaken = await getDateTakenFromPath(fileInfo.fullName) as string;
                    type = (lengthSeconds < 4) ? 'short-video' : 'video';
                }
            } else {
                [width, height] = await getImageDimensions(fileInfo.fullName);
                dateTaken = await getDateTakenFromPath(fileInfo.fullName) as string;
            }

            // Create metadata object
            const photoMeta: PhotoServerModel = {
                dateTaken: dateTaken,
                guid: guid,
                location: fileInfo.fullName,
                name: fileInfo.name,
                type: type,
                width: width,
                height: height,
                lengthSeconds: lengthSeconds,
                sizeKb: Math.floor(fileInfo.length / 1024),
                isFavorite: false,
                isTrash: false,
                sidecarGuid: null,
                referenceGuid: referenceGuid
            };
            photoMetadata.push(photoMeta);

            // Media generation is queued in the background (bounded concurrency),
            // so indexing a large library is not blocked by sharp/ffmpeg.
            scheduleMediaRepair([photoMeta]);

            // Only save every 50th photo to batch database writes. A crash
            // midway is recoverable: the next scan indexes the remaining files.
            i = (i + 1) % 50;
            if (i === 0) {
                savePhotos(photoMetadata);
            }
        } catch (e) {
            const now = new Date().toISOString();
            await fs.appendFile(errorLogFilename, `[${now}] Error loading photo: ${fileInfo.fullName}. Exception: ${e}\n`);
        }
    }

    // Rebuild/validate links after all photos have been indexed.
    normalizeLivePhotoLinks(photoMetadata);
    photoMetadata.sort((a, b) => a.dateTaken.localeCompare(b.dateTaken));

    // Fill in any thumbnails/medium images/loop clips missing for already-indexed
    // entries (e.g. cache cleared, first scan crashed, thumbnail sizes changed).
    scheduleMediaRepair(photoMetadata);

    savePhotos(photoMetadata);
    setPhotos(photoMetadata);
    memoryCache[photosLoadedKey] = true;
    scheduleExtras();
};

export interface ViewParams {
    order: 'asc' | 'desc';
    trash: 'hide' | 'only';
    fav: boolean;
    types: string[];
    camera: string | null;
    /** south, west, north, east */
    bbox: [number, number, number, number] | null;
    /** Only photos in this album */
    album: number | null;
}

export interface MetadataView {
    list: PhotoModel[];
    dateIndex: DateIndexEntry[];
}

// Filters matching what the client offers in its filter menu.
// Note: live-photo-video entries that belong to a still photo are always hidden,
// since they are shown through their reference photo instead.
export const typePredicates: Record<string, (p: PhotoModel) => boolean> = {
    photo: p => p.type === 'photo' && p.sidecarGuid == null,
    live: p => p.sidecarGuid != null,
    video: p => p.type === 'video',
    'short-video': p => p.type === 'short-video'
};

export function parseViewParams(url: URL): ViewParams {
    const types = (url.searchParams.get('types') || '')
        .split(',')
        .map(t => t.trim())
        .filter(t => t in typePredicates);
    const bboxParts = (url.searchParams.get('bbox') || '').split(',').map(Number);
    const bbox = bboxParts.length === 4 && bboxParts.every(n => Number.isFinite(n))
        ? bboxParts as [number, number, number, number]
        : null;
    return {
        order: url.searchParams.get('order') === 'asc' ? 'asc' : 'desc',
        trash: url.searchParams.get('trash') === 'only' ? 'only' : 'hide',
        fav: url.searchParams.get('fav') === '1',
        types,
        camera: url.searchParams.get('camera') || null,
        bbox,
        album: /^\d+$/.test(url.searchParams.get('album') || '') ? Number(url.searchParams.get('album')) : null
    };
}

// Linked Live Photo videos are shown through their still image.
const isHiddenCompanion = (p: PhotoModel) => p.type === 'live-photo-video' && !!p.referenceGuid;

export function toClientPhoto(x: PhotoServerModel): PhotoModel {
    const extras = getExtrasMap().get(x.type === 'live-photo-video' && x.referenceGuid ? x.referenceGuid : x.guid);
    return {
        dateTaken: x.dateTaken,
        guid: x.guid,
        name: x.name,
        type: x.type,
        sizeKb: x.sizeKb,
        width: x.width,
        height: x.height,
        lengthSeconds: x.lengthSeconds,
        isFavorite: getGuidSet('favorites').has(x.guid),
        isTrash: getGuidSet('trash').has(x.guid),
        sidecarGuid: x.sidecarGuid,
        referenceGuid: x.referenceGuid,
        thumbhash: extras?.thumbhash ?? null
    };
}

const inBbox = (lat: number | null, lon: number | null, bbox: [number, number, number, number]): boolean => {
    if (lat == null || lon == null) return false;
    const [s, w, n, e] = bbox;
    if (lat < s || lat > n) return false;
    return w <= e ? lon >= w && lon <= e : lon >= w || lon <= e; // across the antimeridian
};

// One entry per distinct date group (month) so the client can build a date picker
// without downloading all photos. Non-standard dates (e.g. 'error-no-date-found')
// are grouped by their first 7 characters instead.
const buildDateIndex = (list: PhotoModel[]): DateIndexEntry[] => {
    const dateIndex: DateIndexEntry[] = [];
    let lastKey: string | null = null;
    for (let i = 0; i < list.length; i++) {
        const key = (list[i].dateTaken || '').substring(0, 7);
        if (lastKey === null || key !== lastKey) {
            dateIndex.push({ index: i, dateTaken: list[i].dateTaken });
            lastKey = key;
        }
    }
    return dateIndex;
};

const compareDates = (order: 'asc' | 'desc') => (a: PhotoModel, b: PhotoModel) => {
    // Push any "error-no-date-found" entries to the end, in both sort orders
    const aError = a.dateTaken === 'error-no-date-found';
    const bError = b.dateTaken === 'error-no-date-found';
    if (aError && !bError) return 1;
    if (bError && !aError) return -1;
    return order === 'asc'
        ? a.dateTaken.localeCompare(b.dateTaken)
        : b.dateTaken.localeCompare(a.dateTaken);
};

// Cache of the last built (filtered + sorted) view, keyed by filter params and
// anything that can invalidate it (metadata, favorites/trash and extras versions)
let viewCache: { key: string; view: MetadataView } | null = null;

export function getView(params: ViewParams): MetadataView {
    const photos = getPhotos();
    const cacheKey = [JSON.stringify(params), memoryCache[photosVersionKey] || 0, photos.length, versions.favTrash, versions.extras, versions.albums].join('|');
    if (viewCache && viewCache.key === cacheKey) return viewCache.view;

    const favoriteSet = getGuidSet('favorites');
    const trashSet = getGuidSet('trash');
    const extras = getExtrasMap();
    const typeFns = params.types.map(t => typePredicates[t]).filter(fn => fn != null);
    // An album that does not exist (deleted) shows nothing
    const albumSet = params.album != null ? (getAlbumGuids(params.album) ?? new Set<string>()) : null;

    const list: PhotoModel[] = photos
        .filter(x => (params.trash === 'only') === trashSet.has(x.guid))
        .filter(x => !isHiddenCompanion(x))
        .filter(x => !albumSet || albumSet.has(x.guid))
        .filter(x => typeFns.length === 0 || typeFns.some(fn => fn(x)))
        .filter(x => !params.fav || favoriteSet.has(x.guid))
        .filter(x => !params.camera || cameraName(extras.get(x.guid)) === params.camera)
        .filter(x => {
            if (!params.bbox) return true;
            const e = extras.get(x.guid);
            return inBbox(e?.lat ?? null, e?.lon ?? null, params.bbox);
        })
        .map(toClientPhoto)
        .sort(compareDates(params.order));

    const view: MetadataView = { list, dateIndex: buildDateIndex(list) };
    viewCache = { key: cacheKey, view };
    return view;
}

// All albums, newest first, with their photo count and cover (newest photo),
// not counting trashed photos or photos no longer in the library.
export function getAlbums(): AlbumModel[] {
    const trashSet = getGuidSet('trash');
    return listAlbumRows().map(row => {
        const guids = getAlbumGuids(row.id) ?? new Set<string>();
        let count = 0;
        let cover: PhotoServerModel | null = null;
        for (const guid of guids) {
            if (trashSet.has(guid)) continue;
            const photo = findPhoto(guid);
            if (!photo) continue;
            count++;
            if (!cover || photo.dateTaken > cover.dateTaken) cover = photo;
        }
        return { id: row.id, name: row.name, created: row.created, count, coverGuid: cover?.guid ?? null };
    }).sort((a, b) => b.created.localeCompare(a.created));
}

// Photos from the same day of the year in earlier years (excluding trash).
export function getOnThisDay(monthDay: string, currentYear: number, limit = 60): PhotoModel[] {
    const trashSet = getGuidSet('trash');
    return getPhotos()
        .filter(x => !isHiddenCompanion(x) && !trashSet.has(x.guid))
        .filter(x => x.dateTaken.substring(5, 10) === monthDay && Number(x.dateTaken.substring(0, 4)) < currentYear)
        .map(toClientPhoto)
        .sort(compareDates('desc'))
        .slice(0, limit);
}

export interface PlaceCluster {
    lat: number;
    lon: number;
    count: number;
    /** Most recent photo in the cluster, used as its cover */
    guid: string;
}

// Group geotagged photos in the given area into grid cells sized for the map zoom
// level, so the map only draws a few dozen markers however many photos there are.
export function getPlaces(bbox: [number, number, number, number] | null, zoom: number, types: string[] = [], favoritesOnly = false): { total: number; clusters: PlaceCluster[]; bounds: [number, number, number, number] | null } {
    const trashSet = getGuidSet('trash');
    const extras = getExtrasMap();
    const favoriteSet = getGuidSet('favorites');
    const typeFns = types.map(t => typePredicates[t]).filter(fn => fn != null);
    const cell = 360 / Math.pow(2, Math.max(0, Math.min(20, zoom))) / 4; // about 64px at 256px tiles
    const cells = new Map<string, { latSum: number; lonSum: number; count: number; guid: string; date: string }>();
    let total = 0;
    let s = 90, w = 180, n = -90, east = -180;
    for (const p of getPhotos()) {
        if (isHiddenCompanion(p) || trashSet.has(p.guid)) continue;
        // Same type/favorite filters as the grid, so the counts match what "Show" opens
        if (typeFns.length > 0 && !typeFns.some(fn => fn(p))) continue;
        if (favoritesOnly && !favoriteSet.has(p.guid)) continue;
        const e = extras.get(p.guid);
        if (!e || e.lat == null || e.lon == null) continue;
        if (bbox && !inBbox(e.lat, e.lon, bbox)) continue;
        total++;
        if (e.lat < s) s = e.lat;
        if (e.lat > n) n = e.lat;
        if (e.lon < w) w = e.lon;
        if (e.lon > east) east = e.lon;
        const key = `${Math.floor(e.lat / cell)}:${Math.floor(e.lon / cell)}`;
        const c = cells.get(key);
        if (!c) {
            cells.set(key, { latSum: e.lat, lonSum: e.lon, count: 1, guid: p.guid, date: p.dateTaken });
        } else {
            c.latSum += e.lat;
            c.lonSum += e.lon;
            c.count++;
            if (p.dateTaken > c.date && p.dateTaken !== 'error-no-date-found') {
                c.guid = p.guid;
                c.date = p.dateTaken;
            }
        }
    }
    // Grid cells split groups that straddle a cell border, which draws overlapping
    // markers. Merge clusters closer than one cell into the bigger one.
    const raw = Array.from(cells.values())
        .map(c => ({ lat: c.latSum / c.count, lon: c.lonSum / c.count, count: c.count, guid: c.guid, date: c.date }))
        .sort((a, b) => b.count - a.count);
    const clusters: PlaceCluster[] = [];
    const merged: typeof raw = [];
    for (const c of raw) {
        const near = merged.find(m => {
            const dLat = m.lat - c.lat;
            const dLon = (m.lon - c.lon) * Math.cos((m.lat * Math.PI) / 180);
            return Math.hypot(dLat, dLon) < cell;
        });
        if (near) {
            near.lat = (near.lat * near.count + c.lat * c.count) / (near.count + c.count);
            near.lon = (near.lon * near.count + c.lon * c.count) / (near.count + c.count);
            near.count += c.count;
            if (c.date > near.date && c.date !== 'error-no-date-found') { near.guid = c.guid; near.date = c.date; }
        } else {
            merged.push({ ...c });
        }
    }
    for (const m of merged) clusters.push({ lat: m.lat, lon: m.lon, count: m.count, guid: m.guid });
    return { total, clusters, bounds: total > 0 ? [s, w, n, east] : null };
}

export function getCameras(): { camera: string; count: number }[] {
    const trashSet = getGuidSet('trash');
    const extras = getExtrasMap();
    const counts = new Map<string, number>();
    for (const p of getPhotos()) {
        if (isHiddenCompanion(p) || trashSet.has(p.guid)) continue;
        const name = cameraName(extras.get(p.guid));
        if (name) counts.set(name, (counts.get(name) || 0) + 1);
    }
    return Array.from(counts, ([camera, count]) => ({ camera, count })).sort((a, b) => b.count - a.count);
}
