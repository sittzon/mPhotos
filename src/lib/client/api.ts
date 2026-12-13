import { decodePhotos, type AlbumModel, type AlbumSuggestion, type MetadataRangeResponse, type PhotoInfo, type PhotoModel, type PlaceCluster } from '$api';

export interface RangeResult {
    total: number;
    rangeSize: number;
    rangeIndex: number;
    photos: PhotoModel[];
    dateIndex: MetadataRangeResponse['dateIndex'];
}

export async function fetchRange(params: URLSearchParams): Promise<RangeResult | null> {
    try {
        const response = await fetch(`/api/metadata?${params.toString()}`);
        if (!response.ok) {
            console.error('Failed to fetch photo metadata, status:', response.status);
            return null;
        }
        const data: MetadataRangeResponse = await response.json();
        return {
            total: data.total,
            rangeSize: data.rangeSize,
            rangeIndex: data.rangeIndex,
            photos: decodePhotos(data.fields, data.rows),
            dateIndex: data.dateIndex
        };
    } catch (e) {
        console.error('Failed to fetch photo metadata:', e);
        return null;
    }
}

export async function fetchOnThisDay(): Promise<PhotoModel[]> {
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    try {
        const response = await fetch(`/api/onthisday?date=${date}`);
        if (!response.ok) return [];
        const data = await response.json();
        return decodePhotos(data.fields, data.rows);
    } catch {
        return [];
    }
}

export async function fetchCameras(): Promise<{ camera: string; count: number }[]> {
    try {
        const response = await fetch('/api/cameras');
        return response.ok ? await response.json() : [];
    } catch {
        return [];
    }
}

export async function fetchPlaces(bbox: string, zoom: number, filters: string = ''): Promise<{ total: number; clusters: PlaceCluster[]; bounds: [number, number, number, number] | null }> {
    const response = await fetch(`/api/places?bbox=${bbox}&zoom=${zoom}${filters ? '&' + filters : ''}`);
    if (!response.ok) throw new Error(`places: ${response.status}`);
    return response.json();
}

export async function fetchInfo(guid: string): Promise<PhotoInfo | null> {
    try {
        const response = await fetch(`/api/photos/${guid}/info`);
        return response.ok ? await response.json() : null;
    } catch {
        return null;
    }
}

export async function toggle(kind: 'favorites' | 'trash', guid: string): Promise<boolean> {
    const response = await fetch(`/api/${kind}/${guid}`, { method: 'POST' });
    if (!response.ok) throw new Error(`Failed to update ${kind}`);
    return (await response.json()).member;
}

export async function bulk(action: 'favorite' | 'unfavorite' | 'trash' | 'restore', guids: string[]): Promise<void> {
    const response = await fetch('/api/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, guids })
    });
    if (!response.ok) throw new Error(`Bulk ${action} failed`);
}

// Original of one photo, saved under its own name.
export function downloadOne(guid: string): void {
    const a = document.createElement('a');
    a.href = `/api/photos/${guid}?download=1`;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
}

// Several originals as one zip. The selection is registered first, then the
// browser opens the zip URL itself (its own progress and saving, no page memory).
export async function downloadMany(guids: string[]): Promise<void> {
    if (guids.length === 1) return downloadOne(guids[0]);
    const response = await fetch('/api/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guids })
    });
    if (!response.ok) throw new Error('Could not start the download');
    const { url } = await response.json();
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
}

// Web Share with files needs a secure context (HTTPS or localhost) and a browser
// that supports sharing files (mostly mobile).
export const canShareFiles = (): boolean =>
    typeof navigator !== 'undefined' && window.isSecureContext && typeof navigator.canShare === 'function'
    && navigator.canShare({ files: [new File([''], 'x.jpg', { type: 'image/jpeg' })] });

const SHARE_LIMIT = 20;

// Share the originals (HEIC photos are shared as displayable JPEG).
export async function shareMany(photos: PhotoModel[]): Promise<void> {
    const files: File[] = [];
    for (const photo of photos.slice(0, SHARE_LIMIT)) {
        const isImage = photo.type === 'photo';
        const isHeic = /\.hei[cf]$/i.test(photo.name);
        const url = isImage && isHeic ? `/api/photos/${photo.guid}/full` : `/api/photos/${photo.guid}`;
        const response = await fetch(url);
        if (!response.ok) continue;
        const blob = await response.blob();
        const name = isHeic ? photo.name.replace(/\.hei[cf]$/i, '.jpg') : photo.name;
        files.push(new File([blob], name, { type: blob.type }));
    }
    if (files.length === 0) return;
    try {
        await navigator.share({ files });
    } catch (e) {
        if ((e as Error).name !== 'AbortError') throw e;
    }
}

// --- Albums ----------------------------------------------------------------------

async function jsonOrThrow<T>(response: Response, what: string): Promise<T> {
    if (!response.ok) throw new Error((await response.text().catch(() => '')) || `Could not ${what}`);
    return response.json();
}

const postJson = (url: string, body: unknown, method = 'POST') =>
    fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export async function fetchAlbums(): Promise<AlbumModel[]> {
    return jsonOrThrow(await fetch('/api/albums'), 'load albums');
}

export async function createAlbum(name: string, guids: string[] = []): Promise<AlbumModel> {
    return jsonOrThrow(await postJson('/api/albums', { name, guids }), 'create the album');
}

export async function renameAlbum(id: number, name: string): Promise<AlbumModel> {
    return jsonOrThrow(await postJson(`/api/albums/${id}`, { name }, 'PATCH'), 'rename the album');
}

export async function deleteAlbum(id: number): Promise<void> {
    const response = await fetch(`/api/albums/${id}`, { method: 'DELETE' });
    if (!response.ok) throw new Error('Could not delete the album');
}

export async function updateAlbumPhotos(id: number, add: string[], remove: string[] = []): Promise<void> {
    await jsonOrThrow(await postJson(`/api/albums/${id}/photos`, { add, remove }), 'update the album');
}

// The whole album as one zip, named after the album
export async function downloadAlbum(id: number): Promise<void> {
    const { url } = await jsonOrThrow<{ url: string }>(await postJson('/api/download', { album: id }), 'start the download');
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
}

export async function fetchAlbumSuggestions(): Promise<AlbumSuggestion[]> {
    return jsonOrThrow(await fetch('/api/albums/suggestions'), 'load album suggestions');
}

/** Create albums from the accepted folders and/or stop suggesting the dismissed ones */
export async function answerAlbumSuggestions(accept: string[], dismiss: string[] = []): Promise<{ created: number }> {
    return jsonOrThrow(await postJson('/api/albums/suggestions', { accept, dismiss }), 'update album suggestions');
}
