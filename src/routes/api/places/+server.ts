import type { RequestHandler } from '@sveltejs/kit';
import { loadPhotos, getPlaces, typePredicates } from '$lib/server/library';

// GET /api/places?bbox=s,w,n,e&zoom=z: geotagged photos in the area, grouped into
// clusters sized for the zoom level. total = number of photos in the area.
// types/fav: the grid's current filters, so counts match the grid.
export const GET: RequestHandler = async ({ url }) => {
    await loadPhotos();
    const parts = (url.searchParams.get('bbox') || '').split(',').map(Number);
    const bbox = parts.length === 4 && parts.every(Number.isFinite) ? parts as [number, number, number, number] : null;
    const zoom = Number(url.searchParams.get('zoom')) || 2;
    const types = (url.searchParams.get('types') || '').split(',').filter(t => t in typePredicates);
    const fav = url.searchParams.get('fav') === '1';
    return new Response(JSON.stringify(getPlaces(bbox, zoom, types, fav)), { headers: { 'Content-Type': 'application/json' } });
};
