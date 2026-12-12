import { writable } from 'svelte/store';
import { thumbHashToAverageRGBA, thumbHashToDataURL } from 'thumbhash';

// ThumbHash placeholders for grid tiles.
// Decoding one into a blurred PNG takes ~0.2 ms, which adds up to tens of
// milliseconds when a whole screen of tiles appears at once (a fast fling, a jump,
// a pinch to more columns). So decoding happens in a worker: tiles first get the
// hash's average colour (cheap), and the blurred image as soon as the worker has it.
// The grid also warms the cache around the current position while idle.

const MAX = 3000;                          // ~4 KB each
const cache = new Map<string, string>();   // hash -> PNG data URL
const colors = new Map<string, string>();  // hash -> average colour
const pending = new Set<string>();         // sent to the worker, no answer yet
const waiting = new Set<string>();         // wanted by a tile on screen

/** Bumped when placeholders that tiles on screen are waiting for have arrived. */
export const placeholderVersion = writable(0);

let worker: Worker | null | undefined;     // undefined: not created yet; null: unavailable
function getWorker(): Worker | null {
    if (worker !== undefined) return worker;
    if (typeof Worker === 'undefined') return (worker = null);
    try {
        worker = new Worker(new URL('./placeholder.worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (e: MessageEvent<[string, string][]>) => receive(e.data);
        worker.onerror = () => { worker = null; pending.clear(); };
    } catch {
        worker = null;
    }
    return worker;
}

// Move a hash to the young end of the cache, so the oldest entry is evicted first
function touch(hash: string, url: string) {
    cache.delete(hash);
    cache.set(hash, url);
}

function put(hash: string, url: string) {
    if (cache.size >= MAX) cache.delete(cache.keys().next().value as string);
    cache.set(hash, url);
}

let bumpQueued = false;
function receive(results: [string, string][]) {
    let wanted = false;
    for (const [hash, url] of results) {
        pending.delete(hash);
        put(hash, url);
        if (waiting.delete(hash)) wanted = true;
    }
    // One update per frame at most, and only when a tile on screen is waiting
    if (wanted && !bumpQueued) {
        bumpQueued = true;
        requestAnimationFrame(() => { bumpQueued = false; placeholderVersion.update(n => n + 1); });
    }
}

function decodeNow(hash: string): string | null {
    try {
        return thumbHashToDataURL(Uint8Array.from(atob(hash), c => c.charCodeAt(0)));
    } catch {
        return null;
    }
}

function send(hashes: string[], urgent: boolean) {
    const todo: string[] = [];
    for (const h of hashes) {
        const url = cache.get(h);
        if (url) { if (!urgent) touch(h, url); continue; }
        if (urgent || !pending.has(h)) todo.push(h);
    }
    if (todo.length === 0) return;
    const w = getWorker();
    if (!w) {
        // No worker: decode here (only what a tile needs right now)
        if (urgent) {
            for (const h of todo) { const url = decodeNow(h); if (url) put(h, url); waiting.delete(h); }
            placeholderVersion.update(n => n + 1);
        }
        return;
    }
    for (const h of todo) pending.add(h);
    w.postMessage({ hashes: todo, urgent });
}

let urgentBatch: string[] = [];
let urgentQueued = false;
function requestUrgent(hash: string) {
    urgentBatch.push(hash);
    if (urgentQueued) return;
    urgentQueued = true;
    queueMicrotask(() => {
        urgentQueued = false;
        const batch = urgentBatch;
        urgentBatch = [];
        send(batch, true);
    });
}

/** The blurred placeholder image, or null while it is being decoded. Pass
 *  $placeholderVersion as `version` so a component reads it again when it arrives. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function placeholderUrl(hash: string | null | undefined, version?: number): string | null {
    if (!hash) return null;
    const url = cache.get(hash);
    if (url) { touch(hash, url); return url; }
    if (!waiting.has(hash)) {
        waiting.add(hash);
        requestUrgent(hash);
    }
    return null;
}

/** The placeholder's average colour, shown until the blurred image is ready. */
export function placeholderColor(hash: string | null | undefined): string | null {
    if (!hash) return null;
    let color = colors.get(hash);
    if (color) return color;
    try {
        const { r, g, b } = thumbHashToAverageRGBA(Uint8Array.from(atob(hash), c => c.charCodeAt(0)));
        color = `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
    } catch {
        return null;
    }
    if (colors.size >= MAX * 4) colors.delete(colors.keys().next().value as string);
    colors.set(hash, color);
    return color;
}

/** Decode these placeholders in the background, nearest first. */
export function warmPlaceholders(hashes: string[]) {
    // Only as many as the cache holds, so warming does not push out what is on screen
    send(hashes.slice(0, MAX - 200), false);
}
