import type { RequestHandler } from '@sveltejs/kit';
import type { PhotoInfo } from '$api';
import { findPhoto } from '$lib/server/library';
import { getExtrasMap, cameraName } from '$lib/server/db';

// GET /api/photos/<guid>/info: camera, lens and position, for the details panel
export const GET: RequestHandler = async ({ params }) => {
    const photo = findPhoto(params.guid as string);
    if (!photo) return new Response('Not found', { status: 404 });
    const e = getExtrasMap().get(photo.guid);
    const info: PhotoInfo = {
        camera: cameraName(e),
        lens: e?.lens ?? null,
        lat: e?.lat ?? null,
        lon: e?.lon ?? null
    };
    return new Response(JSON.stringify(info), { headers: { 'Content-Type': 'application/json' } });
};
