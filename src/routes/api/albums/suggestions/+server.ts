import type { RequestHandler } from '@sveltejs/kit';
import { createAlbum, dismissFolders } from '$lib/server/db';
import { loadPhotos } from '$lib/server/library';
import { getAlbumSuggestions, suggestionMembers } from '$lib/server/albumSuggestions';

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const folderList = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((f): f is string => typeof f === 'string' && f.length > 0 && f.length < 1000) : [];

// GET /api/albums/suggestions: photo folders that look like events and are not
// albums yet (nor dismissed), newest first
export const GET: RequestHandler = async () => {
    await loadPhotos();
    return json(getAlbumSuggestions());
};

// POST /api/albums/suggestions  {"accept": [folder, ...], "dismiss": [folder, ...]}
// Creates an album for each accepted folder (only folders that are currently
// suggested) and stops suggesting the dismissed ones.
export const POST: RequestHandler = async ({ request }) => {
    const body = await request.json().catch(() => null) as { accept?: unknown; dismiss?: unknown } | null;
    const accept = folderList(body?.accept);
    const dismiss = folderList(body?.dismiss);
    if (accept.length === 0 && dismiss.length === 0) return new Response('Nothing to do', { status: 400 });
    await loadPhotos();
    const suggested = new Map(getAlbumSuggestions().map(s => [s.folder, s]));
    const members = suggestionMembers();
    let created = 0;
    for (const folder of accept) {
        const suggestion = suggested.get(folder);
        if (!suggestion) continue;
        createAlbum(suggestion.name, members.get(folder) ?? [], folder);
        created++;
    }
    dismissFolders(dismiss.filter(f => suggested.has(f)));
    return json({ created });
};
