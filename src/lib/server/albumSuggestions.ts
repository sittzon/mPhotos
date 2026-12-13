import path from 'path';
import { env } from '$env/dynamic/private';
import type { AlbumSuggestion, PhotoServerModel } from '$api';
export type { AlbumSuggestion };
import { getGuidSet, listAlbumRows, getDismissedFolders, versions } from '$lib/server/db';
import { getPhotos } from '$lib/server/library';
import { memoryCache } from '$helpers/memorycache';
import { photosVersionKey } from '$helpers/filehelper';

// Album suggestions from the originals' folder structure. Libraries are usually
// sorted into folders like "2019/20190921 Emil Namngivning" or
// "2004/Thailand 2004-04-02 till 2004-04-17": year (and month) folders for order,
// then one folder per event, sometimes with subfolders per day or per photographer.
// The suggestion is the topmost folder with a real name; photos in its subfolders
// belong to it too. Nothing is created until the user accepts a suggestion.

const originalsDir = env.ORIGINAL_PHOTOS || '/originals';
const MIN_PHOTOS = 2;

// Folder names that sort photos by kind or source rather than by event
const GENERIC = new Set([
    'bilder', 'foton', 'foto', 'photos', 'photo', 'pictures', 'pics', 'images', 'img',
    'film', 'filmer', 'video', 'videos', 'movies', 'klipp',
    'live', 'live photos', 'live-photos', 'livephotos',
    'övrigt', 'ovrigt', 'annat', 'blandat', 'diverse', 'div', 'misc', 'other', 'others', 'various',
    'osorterat', 'osorterade', 'unsorted', 'sorted', 'new', 'nya', 'import', 'imports', 'imported',
    'camera', 'camera roll', 'kamera', 'kamerarulle', 'dcim', 'mobil', 'mobile', 'iphone', 'android',
    'screenshots', 'skärmdumpar', 'skärmbilder', 'whatsapp', 'downloads', 'nedladdat', 'backup',
    'jpg', 'jpeg', 'raw', 'heic', 'edited', 'redigerade', 'original', 'originals', 'export', 'exports'
]);

// Dates and date ranges as they appear in folder names: 2019, 201907, 2019-07,
// 20190921, 2019-09-21, 2019_09_21, ranges joined by "-", "_" or "till"/"to"
const DATE_TOKEN = /\b\d{4}(?:[-_.]?\d{2}){0,2}\b/g;

/** The part of a folder name that says what it is, without dates; '' if none */
function meaning(name: string): string {
    // macOS stores file names decomposed (o + ¨); compare composed
    const rest = name
        .normalize('NFC')
        .replace(DATE_TOKEN, ' ')
        .replace(/\b(till|to|och|and)\b/gi, ' ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .replace(/\b\d{1,2}\b/g, ' ')   // a lone month or day number
        .trim()
        .toLowerCase();
    if (!/\p{L}/u.test(rest)) return '';
    return GENERIC.has(rest) ? '' : rest;
}

const isHiddenCompanion = (p: PhotoServerModel) => p.type === 'live-photo-video' && !!p.referenceGuid;

/** The album folder a photo belongs to, or null (loose files, year folders, generic folders) */
function albumFolderOf(location: string): string | null {
    const rel = path.relative(originalsDir, path.dirname(location));
    if (!rel || rel.startsWith('..')) return null;
    const parts = rel.split(path.sep);
    for (let i = 0; i < parts.length; i++) {
        if (meaning(parts[i])) return parts.slice(0, i + 1).join('/');
    }
    return null;
}

let cache: { key: string; list: AlbumSuggestion[]; members: Map<string, string[]> } | null = null;

export function getAlbumSuggestions(): AlbumSuggestion[] {
    const photos = getPhotos();
    const key = [memoryCache[photosVersionKey] || 0, photos.length, versions.albums, versions.favTrash].join('|');
    if (cache && cache.key === key) return cache.list;

    const trash = getGuidSet('trash');
    const groups = new Map<string, PhotoServerModel[]>();
    for (const photo of photos) {
        if (isHiddenCompanion(photo) || trash.has(photo.guid)) continue;
        const folder = albumFolderOf(photo.location);
        if (!folder) continue;
        let list = groups.get(folder);
        if (!list) groups.set(folder, (list = []));
        list.push(photo);
    }

    // Not again: folders already made into albums, albums with the same name, dismissed folders
    const albums = listAlbumRows();
    const usedFolders = new Set(albums.map(a => a.sourceFolder).filter((f): f is string => !!f));
    const usedNames = new Set(albums.map(a => a.name.toLowerCase()));
    const dismissed = getDismissedFolders();

    const list: (AlbumSuggestion & { median: string })[] = [];
    for (const [folder, items] of groups) {
        if (items.length < MIN_PHOTOS || usedFolders.has(folder) || dismissed.has(folder)) continue;
        const name = suggestedName(folder);
        if (usedNames.has(name.toLowerCase())) continue;
        const dated = items.filter(p => /^\d{4}-\d{2}-\d{2}/.test(p.dateTaken)).sort((a, b) => a.dateTaken.localeCompare(b.dateTaken));
        const cover = dated[Math.round(0.5 * (dated.length - 1))] ?? items[0];
        // Date range without stray photos (a picture from another year in the folder)
        const at = (q: number) => dated[Math.round(q * (dated.length - 1))]?.dateTaken.substring(0, 10) ?? '';
        list.push({
            folder,
            name,
            count: items.length,
            coverGuid: cover.guid,
            from: at(0.05),
            to: at(0.95),
            median: at(0.5)
        });
    }
    // Newest events first
    list.sort((a, b) => b.median.localeCompare(a.median) || a.name.localeCompare(b.name));
    const members = new Map(list.map(s => [s.folder, groups.get(s.folder)!.map(p => p.guid)]));
    const result: AlbumSuggestion[] = list.map(({ median: _median, ...s }) => s);
    cache = { key, list: result, members };
    return result;
}

/** Album name for a folder: its own name, with underscores as spaces */
export function suggestedName(folder: string): string {
    const base = folder.split('/').pop() ?? folder;
    return base.normalize('NFC').replace(/_/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

/** For each current suggestion, the photos its album would get (the folder and its subfolders) */
export function suggestionMembers(): Map<string, string[]> {
    getAlbumSuggestions();
    return cache!.members;
}
