import type { RequestHandler } from '@sveltejs/kit';
import { PHOTO_FIELDS, encodePhotos } from '$api';
import { loadPhotos, getOnThisDay } from '$lib/server/library';

// GET /api/onthisday?date=YYYY-MM-DD: photos from the same day in earlier years.
// The client sends its own date so the day matches its time zone.
export const GET: RequestHandler = async ({ url }) => {
    await loadPhotos();
    const date = url.searchParams.get('date') || new Date().toISOString().substring(0, 10);
    const match = /^(\d{4})-(\d{2}-\d{2})$/.exec(date);
    if (!match) return new Response('Invalid date', { status: 400 });
    const photos = getOnThisDay(match[2], Number(match[1]));
    return new Response(JSON.stringify({ fields: [...PHOTO_FIELDS], rows: encodePhotos(photos) }), {
        headers: { 'Content-Type': 'application/json' }
    });
};
