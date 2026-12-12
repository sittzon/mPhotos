/// <reference lib="webworker" />
// Decodes ThumbHash placeholders into small PNG data URLs off the main thread.
// Messages in: { hashes: string[], urgent: boolean }. Urgent hashes (tiles already
// on screen) jump ahead of background warming. Messages out: [hash, dataURL][].
import { thumbHashToDataURL } from 'thumbhash';

const urgentQueue = new Set<string>();
const backgroundQueue = new Set<string>();
let scheduled = false;
const SLICE = 24; // decodes per slice; new messages are read between slices

function decode(hash: string): string | null {
    try {
        return thumbHashToDataURL(Uint8Array.from(atob(hash), c => c.charCodeAt(0)));
    } catch {
        return null;
    }
}

function take(): string | undefined {
    for (const queue of [urgentQueue, backgroundQueue]) {
        const first = queue.values().next();
        if (!first.done) {
            queue.delete(first.value);
            urgentQueue.delete(first.value);
            backgroundQueue.delete(first.value);
            return first.value;
        }
    }
    return undefined;
}

function work() {
    scheduled = false;
    const out: [string, string][] = [];
    for (let i = 0; i < SLICE; i++) {
        const hash = take();
        if (hash === undefined) break;
        const url = decode(hash);
        if (url) out.push([hash, url]);
    }
    if (out.length) postMessage(out);
    if (urgentQueue.size || backgroundQueue.size) schedule();
}

function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(work, 0);
}

onmessage = (e: MessageEvent<{ hashes: string[]; urgent: boolean }>) => {
    const { hashes, urgent } = e.data;
    for (const hash of hashes) {
        if (urgent) {
            backgroundQueue.delete(hash);
            urgentQueue.add(hash);
        } else if (!urgentQueue.has(hash)) {
            backgroundQueue.add(hash);
        }
    }
    schedule();
};
