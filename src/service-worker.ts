/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
import { build, files, version } from '$service-worker';

// Offline cache for the app shell and grid thumbnails, so reopening the app is
// instant and browsing already-seen parts of the library works on a bad connection.
// Note: browsers only run service workers on HTTPS or localhost.

const sw = self as unknown as ServiceWorkerGlobalScope;
const SHELL = `shell-${version}`;
const THUMBS = 'thumbs-v1';
const MAX_THUMBS = 4000;
const shellAssets = [...build, ...files.filter(f => !f.endsWith('.map'))];

sw.addEventListener('install', (event) => {
    event.waitUntil(caches.open(SHELL).then(cache => cache.addAll(shellAssets)).then(() => sw.skipWaiting()));
});

sw.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        for (const key of await caches.keys()) {
            if (key.startsWith('shell-') && key !== SHELL) await caches.delete(key);
        }
        await sw.clients.claim();
    })());
});

// Keep the thumbnail cache bounded (oldest entries out first).
let trimming = false;
async function trimThumbs() {
    if (trimming) return;
    trimming = true;
    try {
        const cache = await caches.open(THUMBS);
        const keys = await cache.keys();
        for (let i = 0; i < keys.length - MAX_THUMBS; i++) await cache.delete(keys[i]);
    } finally {
        trimming = false;
    }
}

sw.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.origin !== sw.location.origin) return;

    // Grid thumbnails: cache first, refreshed in the background (stale-while-revalidate).
    if (/^\/api\/photos\/[a-f0-9]{64}\/thumb$/.test(url.pathname)) {
        event.respondWith((async () => {
            const cache = await caches.open(THUMBS);
            const cached = await cache.match(request);
            const network = fetch(request).then(response => {
                if (response.ok) {
                    cache.put(request, response.clone()).then(trimThumbs);
                }
                return response;
            });
            if (cached) {
                event.waitUntil(network.catch(() => undefined));
                return cached;
            }
            return network;
        })());
        return;
    }

    // Built app files never change for a version: cache first.
    if (shellAssets.includes(url.pathname)) {
        event.respondWith(caches.match(request).then(cached => cached ?? fetch(request)));
        return;
    }

    // The page itself: network first, cached copy when offline.
    if (request.mode === 'navigate') {
        event.respondWith((async () => {
            try {
                const response = await fetch(request);
                const cache = await caches.open(SHELL);
                cache.put('/', response.clone());
                return response;
            } catch {
                return (await caches.match('/')) ?? Response.error();
            }
        })());
    }
});
