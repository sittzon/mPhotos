import type { RequestHandler } from '@sveltejs/kit';
import { isGuid } from '$helpers/filehelper';
import { toggleMembership } from '$lib/server/db';

// POST /api/trash/<guid>: toggle. Returns {"member": true|false}, the new state.
export const POST: RequestHandler = async ({ params }) => {
    const guid = params.guid;
    if (!isGuid(guid)) return new Response('Invalid guid', { status: 400 });
    try {
        const member = toggleMembership('trash', guid);
        return new Response(JSON.stringify({ member }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    } catch (err) {
        console.error('Error saving trash', err);
        return new Response('Error saving trash', { status: 500 });
    }
};
