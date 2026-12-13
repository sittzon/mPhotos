import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { env } from '$env/dynamic/private';
import type { PhotoServerModel } from '$api';

// SQLite store for photo metadata, favorites, trash and per-photo extras
// (placeholder hash, GPS, camera). Replaces metadata.json / favorites.json /
// trash.json, which had to be rewritten in full on every change.
// The full photo list is still kept in memory for fast filtering; this module
// persists only the rows that actually changed.

const thumbsDir = env.GENERATED_THUMBNAILS || '/thumbs';
const dbFilename = path.join(thumbsDir, env.DATABASE_FILE || 'mphotos.db');
const legacyMetadataFilename = path.join(thumbsDir, env.METADATA_FILE || 'metadata.json');
const legacyFavoritesFilename = path.join(thumbsDir, env.FAVORITES_FILE || 'favorites.json');
const legacyTrashFilename = path.join(thumbsDir, env.TRASH_FILE || 'trash.json');

export interface PhotoExtras {
    guid: string;
    thumbhash: string | null;
    lat: number | null;
    lon: number | null;
    make: string | null;
    model: string | null;
    lens: string | null;
    hashDone: number;
    exifDone: number;
}

let db: DatabaseSync | null = null;

// Serialized row per guid, as last written. Lets savePhotos write only rows
// whose content changed instead of the whole library.
const savedRows = new Map<string, string>();

// Bumped whenever favorites/trash or extras change, so derived caches can be invalidated.
export const versions = { favTrash: 0, extras: 0, albums: 0 };

const readJsonArray = (filename: string): unknown[] | null => {
    try {
        const parsed = JSON.parse(fs.readFileSync(filename, 'utf-8'));
        return Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
};

export function getDb(): DatabaseSync {
    if (db) return db;
    fs.mkdirSync(thumbsDir, { recursive: true });
    db = new DatabaseSync(dbFilename);
    db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS photos (
            guid TEXT PRIMARY KEY,
            location TEXT NOT NULL,
            name TEXT NOT NULL,
            dateTaken TEXT NOT NULL,
            type TEXT NOT NULL,
            width INTEGER NOT NULL,
            height INTEGER NOT NULL,
            lengthSeconds REAL,
            sizeKb INTEGER NOT NULL,
            sidecarGuid TEXT,
            referenceGuid TEXT
        );
        CREATE TABLE IF NOT EXISTS favorites (guid TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS trash (guid TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS extras (
            guid TEXT PRIMARY KEY,
            thumbhash TEXT,
            lat REAL,
            lon REAL,
            make TEXT,
            model TEXT,
            lens TEXT,
            hashDone INTEGER NOT NULL DEFAULT 0,
            exifDone INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS albums (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            created TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS album_photos (
            albumId INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
            guid TEXT NOT NULL,
            added TEXT NOT NULL,
            PRIMARY KEY (albumId, guid)
        );
    `);
    // Albums made from a photo folder remember it (added after the first albums release)
    const albumColumns = db.prepare('PRAGMA table_info(albums)').all() as { name: string }[];
    if (!albumColumns.some(c => c.name === 'sourceFolder')) db.exec('ALTER TABLE albums ADD COLUMN sourceFolder TEXT');
    migrateFromJson(db);
    return db;
}

// One-time import of the JSON files written by earlier versions. The JSON files
// are left in place untouched, as a backup.
function migrateFromJson(database: DatabaseSync): void {
    const done = database.prepare(`SELECT value FROM settings WHERE key = 'migratedFromJson'`).get();
    if (done) return;

    const photos = readJsonArray(legacyMetadataFilename) as PhotoServerModel[] | null;
    const favorites = readJsonArray(legacyFavoritesFilename) as string[] | null;
    const trash = readJsonArray(legacyTrashFilename) as string[] | null;

    database.exec('BEGIN');
    try {
        if (photos) {
            const insert = photoUpsert(database);
            for (const photo of photos) insert.run(...photoRow(photo));
            console.log(`[db] Imported ${photos.length} photos from ${legacyMetadataFilename}`);
        }
        const insertFav = database.prepare('INSERT OR IGNORE INTO favorites (guid) VALUES (?)');
        for (const guid of favorites ?? []) if (typeof guid === 'string') insertFav.run(guid);
        const insertTrash = database.prepare('INSERT OR IGNORE INTO trash (guid) VALUES (?)');
        for (const guid of trash ?? []) if (typeof guid === 'string') insertTrash.run(guid);
        database.prepare(`INSERT INTO settings (key, value) VALUES ('migratedFromJson', ?)`).run(new Date().toISOString());
        database.exec('COMMIT');
    } catch (e) {
        database.exec('ROLLBACK');
        throw e;
    }
}

const photoUpsert = (database: DatabaseSync) => database.prepare(`
    INSERT INTO photos (guid, location, name, dateTaken, type, width, height, lengthSeconds, sizeKb, sidecarGuid, referenceGuid)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(guid) DO UPDATE SET
        location = excluded.location, name = excluded.name, dateTaken = excluded.dateTaken,
        type = excluded.type, width = excluded.width, height = excluded.height,
        lengthSeconds = excluded.lengthSeconds, sizeKb = excluded.sizeKb,
        sidecarGuid = excluded.sidecarGuid, referenceGuid = excluded.referenceGuid
`);

const photoRow = (p: PhotoServerModel) => [
    p.guid, p.location, p.name, p.dateTaken, p.type, p.width, p.height,
    p.lengthSeconds ?? null, p.sizeKb, p.sidecarGuid ?? null, p.referenceGuid ?? null
] as const;

export function loadPhotosFromDb(): PhotoServerModel[] {
    const rows = getDb().prepare('SELECT * FROM photos ORDER BY dateTaken').all() as unknown as PhotoServerModel[];
    savedRows.clear();
    for (const row of rows) {
        row.isFavorite = false;
        row.isTrash = false;
        savedRows.set(row.guid, JSON.stringify(photoRow(row)));
    }
    return rows;
}

// Persist the given full photo list: upsert changed rows, delete missing ones.
export function savePhotos(photos: PhotoServerModel[]): void {
    const database = getDb();
    const upsert = photoUpsert(database);
    const remove = database.prepare('DELETE FROM photos WHERE guid = ?');
    const present = new Set<string>();
    let written = 0;
    let removed = 0;

    database.exec('BEGIN');
    try {
        for (const photo of photos) {
            present.add(photo.guid);
            const row = photoRow(photo);
            const serialized = JSON.stringify(row);
            if (savedRows.get(photo.guid) === serialized) continue;
            upsert.run(...row);
            savedRows.set(photo.guid, serialized);
            written++;
        }
        for (const guid of Array.from(savedRows.keys())) {
            if (present.has(guid)) continue;
            remove.run(guid);
            savedRows.delete(guid);
            removed++;
        }
        database.exec('COMMIT');
    } catch (e) {
        database.exec('ROLLBACK');
        throw e;
    }
    if (written || removed) console.log(`[db] Saved ${written} changed, removed ${removed} photos`);
}

// --- Favorites / trash ---------------------------------------------------------

const guidSetCache: Record<'favorites' | 'trash', Set<string> | null> = { favorites: null, trash: null };

export function getGuidSet(table: 'favorites' | 'trash'): Set<string> {
    const cached = guidSetCache[table];
    if (cached) return cached;
    const rows = getDb().prepare(`SELECT guid FROM ${table}`).all() as { guid: string }[];
    const set = new Set(rows.map(r => r.guid));
    guidSetCache[table] = set;
    return set;
}

// Set membership for many guids at once. Returns the new state for each guid.
export function setMembership(table: 'favorites' | 'trash', guids: string[], member: boolean): void {
    const database = getDb();
    const statement = member
        ? database.prepare(`INSERT OR IGNORE INTO ${table} (guid) VALUES (?)`)
        : database.prepare(`DELETE FROM ${table} WHERE guid = ?`);
    database.exec('BEGIN');
    try {
        for (const guid of guids) statement.run(guid);
        database.exec('COMMIT');
    } catch (e) {
        database.exec('ROLLBACK');
        throw e;
    }
    const set = getGuidSet(table);
    for (const guid of guids) {
        if (member) set.add(guid); else set.delete(guid);
    }
    versions.favTrash++;
}

export function toggleMembership(table: 'favorites' | 'trash', guid: string): boolean {
    const member = !getGuidSet(table).has(guid);
    setMembership(table, [guid], member);
    return member;
}

// --- Albums --------------------------------------------------------------------
// Virtual albums: names plus sets of photo guids. Kept in memory once read.

export interface AlbumRow { id: number; name: string; created: string; sourceFolder: string | null }

/** A usable album name (trimmed, single spaces, at most 100 characters), or null */
export const cleanAlbumName = (name: unknown): string | null => {
    if (typeof name !== 'string') return null;
    const trimmed = name.trim().replace(/\s+/g, ' ').slice(0, 100);
    return trimmed.length > 0 ? trimmed : null;
};

let albumCache: { albums: Map<number, AlbumRow>; members: Map<number, Set<string>> } | null = null;

function albumState() {
    if (albumCache) return albumCache;
    const database = getDb();
    const albums = new Map<number, AlbumRow>();
    for (const row of database.prepare('SELECT id, name, created, sourceFolder FROM albums').all() as unknown as AlbumRow[]) {
        albums.set(row.id, { id: row.id, name: row.name, created: row.created, sourceFolder: row.sourceFolder ?? null });
    }
    const members = new Map<number, Set<string>>();
    for (const id of albums.keys()) members.set(id, new Set());
    for (const row of database.prepare('SELECT albumId, guid FROM album_photos').all() as { albumId: number; guid: string }[]) {
        members.get(row.albumId)?.add(row.guid);
    }
    albumCache = { albums, members };
    return albumCache;
}

function inTransaction(fn: () => void) {
    const database = getDb();
    database.exec('BEGIN');
    try {
        fn();
        database.exec('COMMIT');
    } catch (e) {
        database.exec('ROLLBACK');
        throw e;
    }
}

export function listAlbumRows(): AlbumRow[] {
    return [...albumState().albums.values()];
}

export function getAlbumRow(id: number): AlbumRow | undefined {
    return albumState().albums.get(id);
}

export function getAlbumGuids(id: number): Set<string> | undefined {
    return albumState().members.get(id);
}

export function createAlbum(name: string, guids: string[] = [], sourceFolder: string | null = null): AlbumRow {
    const state = albumState();
    const created = new Date().toISOString();
    let id = 0;
    inTransaction(() => {
        const result = getDb().prepare('INSERT INTO albums (name, created, sourceFolder) VALUES (?, ?, ?)').run(name, created, sourceFolder);
        id = Number(result.lastInsertRowid);
        const insert = getDb().prepare('INSERT OR IGNORE INTO album_photos (albumId, guid, added) VALUES (?, ?, ?)');
        for (const guid of guids) insert.run(id, guid, created);
    });
    const row = { id, name, created, sourceFolder };
    state.albums.set(id, row);
    state.members.set(id, new Set(guids));
    versions.albums++;
    return row;
}

export function renameAlbum(id: number, name: string): boolean {
    const row = albumState().albums.get(id);
    if (!row) return false;
    getDb().prepare('UPDATE albums SET name = ? WHERE id = ?').run(name, id);
    row.name = name;
    versions.albums++;
    return true;
}

export function deleteAlbum(id: number): boolean {
    const state = albumState();
    if (!state.albums.has(id)) return false;
    inTransaction(() => {
        getDb().prepare('DELETE FROM album_photos WHERE albumId = ?').run(id);
        getDb().prepare('DELETE FROM albums WHERE id = ?').run(id);
    });
    state.albums.delete(id);
    state.members.delete(id);
    versions.albums++;
    return true;
}

// Folders the user chose not to turn into albums
export function getDismissedFolders(): Set<string> {
    const row = getDb().prepare(`SELECT value FROM settings WHERE key = 'dismissedAlbumFolders'`).get() as { value: string } | undefined;
    try {
        const list = row ? JSON.parse(row.value) : [];
        return new Set(Array.isArray(list) ? list.filter((x: unknown) => typeof x === 'string') : []);
    } catch {
        return new Set();
    }
}

export function dismissFolders(folders: string[]): void {
    if (folders.length === 0) return;
    const set = getDismissedFolders();
    for (const f of folders) set.add(f);
    getDb().prepare(`INSERT INTO settings (key, value) VALUES ('dismissedAlbumFolders', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify([...set]));
    versions.albums++;
}

/** Add and/or remove photos. Returns false when the album does not exist. */
export function updateAlbumPhotos(id: number, add: string[], remove: string[]): boolean {
    const set = albumState().members.get(id);
    if (!set) return false;
    const now = new Date().toISOString();
    inTransaction(() => {
        const insert = getDb().prepare('INSERT OR IGNORE INTO album_photos (albumId, guid, added) VALUES (?, ?, ?)');
        const del = getDb().prepare('DELETE FROM album_photos WHERE albumId = ? AND guid = ?');
        for (const guid of add) insert.run(id, guid, now);
        for (const guid of remove) del.run(id, guid);
    });
    for (const guid of add) set.add(guid);
    for (const guid of remove) set.delete(guid);
    versions.albums++;
    return true;
}

// --- Extras --------------------------------------------------------------------

let extrasCache: Map<string, PhotoExtras> | null = null;

export function getExtrasMap(): Map<string, PhotoExtras> {
    if (extrasCache) return extrasCache;
    const rows = getDb().prepare('SELECT * FROM extras').all() as unknown as PhotoExtras[];
    extrasCache = new Map(rows.map(r => [r.guid, r]));
    return extrasCache;
}

export function saveExtras(list: PhotoExtras[]): void {
    if (list.length === 0) return;
    const database = getDb();
    const upsert = database.prepare(`
        INSERT INTO extras (guid, thumbhash, lat, lon, make, model, lens, hashDone, exifDone)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(guid) DO UPDATE SET
            thumbhash = excluded.thumbhash, lat = excluded.lat, lon = excluded.lon,
            make = excluded.make, model = excluded.model, lens = excluded.lens,
            hashDone = excluded.hashDone, exifDone = excluded.exifDone
    `);
    database.exec('BEGIN');
    try {
        for (const e of list) {
            upsert.run(e.guid, e.thumbhash, e.lat, e.lon, e.make, e.model, e.lens, e.hashDone, e.exifDone);
        }
        database.exec('COMMIT');
    } catch (err) {
        database.exec('ROLLBACK');
        throw err;
    }
    const map = getExtrasMap();
    for (const e of list) map.set(e.guid, e);
    versions.extras++;
}

// Forget extras of a photo whose file changed or was removed.
export function deleteExtras(guids: string[]): void {
    if (guids.length === 0) return;
    const statement = getDb().prepare('DELETE FROM extras WHERE guid = ?');
    for (const guid of guids) statement.run(guid);
    const map = getExtrasMap();
    for (const guid of guids) map.delete(guid);
    versions.extras++;
}

// Brand from the EXIF make: "CASIO COMPUTER CO.,LTD." -> "CASIO",
// "OLYMPUS IMAGING CORP." -> "OLYMPUS", "Konica Minolta Camera, Inc." -> "Konica Minolta"
const brand = (make: string): string => {
    const m = make.trim();
    if (/^konica minolta/i.test(m)) return m.substring(0, 'Konica Minolta'.length);
    return m.split(/[\s,]+/)[0];
};

export const cameraName = (e: PhotoExtras | undefined): string | null => {
    if (!e || !e.model) return null;
    const model = e.model.trim();
    const make = brand(e.make || '');
    // Models often repeat the make ("Canon EOS R6", "NIKON D750")
    if (!make || model.toLowerCase().startsWith(make.toLowerCase())) return model;
    return `${make} ${model}`;
};
