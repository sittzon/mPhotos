export interface PhotoModel {
  dateTaken: string;
  guid: string;
  name: string;
  type: 'photo' | 'video' | 'short-video' | 'live-photo-video';
  width: number;
  height: number;
  lengthSeconds: number | null;
  sizeKb: number;
  isFavorite: boolean;
  isTrash: boolean;
  sidecarGuid: string | null;
  referenceGuid: string | null;
  /** Base64 ThumbHash of the thumbnail, shown as a blurred placeholder while it loads */
  thumbhash?: string | null;
}

export interface PhotoServerModel extends PhotoModel {
    location: string;
}

export interface DateIndexEntry {
    /** Index of the first photo of this date group in the current filtered/sorted order */
    index: number;
    /** dateTaken of the first photo of the group, e.g. "2024-03-01 12:00:00" */
    dateTaken: string;
}

export interface MetadataRangeResponse {
    /** Total number of photos matching the current filters, across all ranges */
    total: number;
    /** Number of photos per range */
    rangeSize: number;
    /** 0-based index of the returned range */
    rangeIndex: number;
    /** Field names of each row in `rows` (see PHOTO_FIELDS) */
    fields: string[];
    /** The photos of this range, one array per photo (compact encoding, see decodePhotos) */
    rows: unknown[][];
    /** Compact month index over the full filtered/sorted list, for the date picker */
    dateIndex: DateIndexEntry[];
}

// Compact wire format for photo lists: one array per photo instead of an object,
// so field names are not repeated for every photo. isFavorite/isTrash are packed
// into one flags number (bit 0 favorite, bit 1 trash).
export const PHOTO_FIELDS = ['guid', 'dateTaken', 'name', 'type', 'width', 'height', 'lengthSeconds', 'sizeKb', 'flags', 'sidecarGuid', 'referenceGuid', 'thumbhash'] as const;

export function encodePhotos(photos: PhotoModel[]): unknown[][] {
    return photos.map(p => [
        p.guid, p.dateTaken, p.name, p.type, p.width, p.height, p.lengthSeconds, p.sizeKb,
        (p.isFavorite ? 1 : 0) | (p.isTrash ? 2 : 0), p.sidecarGuid, p.referenceGuid, p.thumbhash ?? null
    ]);
}

export function decodePhotos(fields: readonly string[], rows: unknown[][]): PhotoModel[] {
    const at = (name: string) => fields.indexOf(name);
    const i = Object.fromEntries(PHOTO_FIELDS.map(f => [f, at(f)])) as Record<typeof PHOTO_FIELDS[number], number>;
    return rows.map(r => {
        const flags = (r[i.flags] as number) || 0;
        return {
            guid: r[i.guid] as string,
            dateTaken: r[i.dateTaken] as string,
            name: r[i.name] as string,
            type: r[i.type] as PhotoModel['type'],
            width: r[i.width] as number,
            height: r[i.height] as number,
            lengthSeconds: r[i.lengthSeconds] as number | null,
            sizeKb: r[i.sizeKb] as number,
            isFavorite: (flags & 1) !== 0,
            isTrash: (flags & 2) !== 0,
            sidecarGuid: r[i.sidecarGuid] as string | null,
            referenceGuid: r[i.referenceGuid] as string | null,
            thumbhash: i.thumbhash >= 0 ? (r[i.thumbhash] as string | null) : null
        };
    });
}

export interface PhotoInfo {
    camera: string | null;
    lens: string | null;
    lat: number | null;
    lon: number | null;
}

export interface PlaceCluster {
    lat: number;
    lon: number;
    count: number;
    guid: string;
}

/** A virtual album: a named set of photos (the originals are not touched). */
export interface AlbumModel {
    id: number;
    name: string;
    created: string;
    /** Photos in the album, not counting trashed ones */
    count: number;
    /** Photo shown on the album card (newest in the album), null when empty */
    coverGuid: string | null;
}

/** A photo folder that looks like an event, offered as an album (see albumSuggestions.ts) */
export interface AlbumSuggestion {
    /** Folder relative to the originals folder, e.g. "2019/20190921 Emil Namngivning" */
    folder: string;
    name: string;
    count: number;
    coverGuid: string;
    /** Date of the first and last photo (YYYY-MM-DD) */
    from: string;
    to: string;
}
