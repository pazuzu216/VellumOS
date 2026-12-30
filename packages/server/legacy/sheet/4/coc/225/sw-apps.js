// sw-apps.js — Root-scope Service Worker for installed app packages
// This SW runs at scope '/' so it can intercept /_vfs_app/ sub-resource requests
// from within app iframes (which are outside the main SW's /sheet/4/coc/223/ scope).

self.addEventListener('install', function(event) {
    self.skipWaiting();
});

self.addEventListener('activate', function(event) {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', function(event) {
    var pathname = new URL(event.request.url).pathname;
    if (!pathname.startsWith('/_vfs_app/')) return;

    event.respondWith(
        caches.open('coc-installed-apps-v1').then(function(cache) {
            return cache.match(event.request).then(function(response) {
                return response || new Response('App file not found: ' + pathname, {
                    status: 404,
                    statusText: 'Not Found'
                });
            });
        })
    );
});
