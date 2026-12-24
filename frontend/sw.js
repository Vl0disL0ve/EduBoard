// Service Worker для офлайн-кеширования интерфейса исключительно на машине ВЛАДЕЛЬЦА
const CACHE_NAME = 'eduboard-owner-v1';
const ASSETS = ['/', '/css/style.css', '/js/state.js', '/js/canvas.js', '/js/nodes.js', '/js/sync.js', '/js/app.js'];

// При установке кешируем базовую статику интерфейса
self.addEventListener('install', e => {
    e.waitUntil(caches.open(CACHE_NAME).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

// При активации удаляем устаревшие версии кеша
self.addEventListener('activate', e => {
    e.waitUntil(
        caches.keys()
            .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

// Стратегия Network-First: если сервер доступен — берём свежее и обновляем кеш, если выключен — отдаём из кеша
self.addEventListener('fetch', e => {
    if (e.request.method !== 'GET' || !e.request.url.startsWith('http')) return;
    e.respondWith(
        fetch(e.request)
            .then(res => {
                const clone = res.clone();
                caches.open(CACHE_NAME).then(c => c.put(e.request, clone));
                return res;
            })
            .catch(() => caches.match(e.request))
    );
});
