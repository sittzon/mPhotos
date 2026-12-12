import type { RequestHandler } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { PHOTO_FIELDS, encodePhotos, type MetadataRangeResponse } from '$api';
import { loadPhotos, getView, parseViewParams } from '$lib/server/library';

const defaultRangeSize = Number(env.METADATA_RANGE_SIZE) || 200;

/// GET /api/metadata
/// Returns photo metadata in ranges (paged), together with the total number of
/// matching photos and a compact date index for the date picker.
///
/// Query params:
///   range  - 0-based range index to return (default 0)
///   size   - number of photos per range (default 200)
///   order  - "desc" (newest first, default) or "asc" (oldest first)
///   trash  - "hide" (default) or "only"
///   fav    - "1" to only include favorites
///   types  - comma separated subset of: photo,live,video,short-video (default: all)
///   camera - only photos taken with this camera (name as listed by /api/cameras)
///   bbox   - south,west,north,east: only geotagged photos inside this area
export const GET: RequestHandler = async ({ url }) => {
    await loadPhotos();
    const params = parseViewParams(url);
    const rangeSize = Math.max(1, parseInt(url.searchParams.get('size') || '', 10) || defaultRangeSize);
    const rangeIndex = Math.max(0, parseInt(url.searchParams.get('range') || '', 10) || 0);

    const { list, dateIndex } = getView(params);
    const start = rangeIndex * rangeSize;
    const payload: MetadataRangeResponse = {
        total: list.length,
        rangeSize,
        rangeIndex,
        fields: [...PHOTO_FIELDS],
        rows: encodePhotos(list.slice(start, start + rangeSize)),
        dateIndex
    };
    return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' }
    });
};
