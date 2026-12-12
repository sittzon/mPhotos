import type { RequestHandler } from '@sveltejs/kit';
import { loadPhotos, getCameras } from '$lib/server/library';

// GET /api/cameras: cameras in the library with photo counts, most used first
export const GET: RequestHandler = async () => {
    await loadPhotos();
    return new Response(JSON.stringify(getCameras()), { headers: { 'Content-Type': 'application/json' } });
};
