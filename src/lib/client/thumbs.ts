import { env } from '$env/dynamic/public';

// Grid thumbnail URLs, spread over extra ports of the same server.
// Over plain HTTP a browser downloads at most 6 files at a time per address and
// port, so a screen of 60 thumbnails takes ~10 round trips. The container also
// listens on the ports in PUBLIC_THUMB_PORTS; each thumbnail always goes to the same
// port (picked from its id), so the browser cache keeps working.
// A port is only used once it has answered, and a failed thumbnail falls back to
// the page's own address (see sameOriginThumb).

const STORAGE_KEY = 'mphotos-thumb-origins';
const extraPorts = (env.PUBLIC_THUMB_PORTS ?? '')
    .split(',')
    .map(p => p.trim())
    .filter(p => /^\d+$/.test(p));

let origins: string[] = [''];   // '' = the page's own address
let started = false;

function start() {
    started = true;
    if (typeof location === 'undefined' || extraPorts.length === 0) return;
    const candidates = extraPorts
        .filter(p => p !== location.port)
        .map(p => `${location.protocol}//${location.hostname}:${p}`);

    // Ports that answered last time can be used straight away
    try {
        const saved: string[] = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
        const known = saved.filter(o => candidates.includes(o));
        if (known.length) origins = ['', ...known];
    } catch { /* ignore */ }

    // Check each port (an opaque response is enough: it means the port answered)
    Promise.all(candidates.map(async origin => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3000);
        try {
            await fetch(`${origin}/favicon.svg`, { mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });
            return origin;
        } catch {
            return null;
        } finally {
            clearTimeout(timer);
        }
    })).then(results => {
        const ok = results.filter((o): o is string => !!o);
        origins = ['', ...ok];
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(ok)); } catch { /* ignore */ }
    });
}

/** URL of a grid thumbnail: '' = regular, 's' = small, 'l' = large */
export function thumbUrl(guid: string | undefined, size: '' | 's' | 'l' = ''): string {
    if (!started) start();
    const path = `/api/photos/${guid}/thumb${size ? `?s=${size}` : ''}`;
    if (origins.length === 1 || !guid) return path;
    const slot = parseInt(guid.slice(0, 6), 16) % origins.length;
    return origins[slot] + path;
}

/** The same thumbnail from the page's own address (for retrying a failed one). */
export function sameOriginThumb(url: string): string {
    return url.replace(/^https?:\/\/[^/]+/, '');
}
