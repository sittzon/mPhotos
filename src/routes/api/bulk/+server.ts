import type { RequestHandler } from '@sveltejs/kit';
import { isGuid } from '$helpers/filehelper';
import { setMembership } from '$lib/server/db';

const actions = {
    favorite: ['favorites', true],
    unfavorite: ['favorites', false],
    trash: ['trash', true],
    restore: ['trash', false]
} as const;

// POST /api/bulk  {"action": "favorite"|"unfavorite"|"trash"|"restore", "guids": [...]}
// Sets favorite/trash state for many photos at once (multi-select).
export const POST: RequestHandler = async ({ request }) => {
    const body = await request.json().catch(() => null) as { action?: string; guids?: unknown } | null;
    const action = body?.action && body.action in actions ? actions[body.action as keyof typeof actions] : null;
    const guids = Array.isArray(body?.guids) ? (body!.guids as unknown[]).filter(isGuid) : [];
    if (!action || guids.length === 0) return new Response('Invalid request', { status: 400 });
    try {
        setMembership(action[0], guids, action[1]);
        return new Response(JSON.stringify({ updated: guids.length }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    } catch (err) {
        console.error('Bulk update failed', err);
        return new Response('Bulk update failed', { status: 500 });
    }
};
