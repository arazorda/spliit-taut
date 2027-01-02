// Keeps the app's files, and the pages that were opened, for when there is no network.
//
// - A page names its files under /_taut/build/<build>/. What is at such an address never changes, so it is asked for once.
// - Pages come from the network. Without one, the last copy is shown, and offline.html if there is none.
// - Pictures come from the cache and are renewed behind the scenes.
// - Everything else, such as calls to the server, is not touched.
//
// One cache holds the pages and the files of one build. It goes as soon as a page of another build arrives, so a kept page
// always finds the files it was made with.

const FIXED = 'spliit-fixed'
const OFFLINE = '/offline.html'
const ALWAYS = [OFFLINE, '/manifest.webmanifest', '/logo-with-text.png', '/logo/192x192.png', '/logo/512x512.png']
const BUILD = /\/_taut\/build\/([0-9a-f]{16})\//

self.addEventListener('install', (event) => {
  // The worker holds no files of the app itself, so a new one can take over at once.
  self.skipWaiting()
  event.waitUntil(
    caches
      .open(FIXED)
      .then((cache) => Promise.allSettled(ALWAYS.map((path) => cache.add(new Request(path, { cache: 'reload' }))))),
  )
})

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

async function keepPage(request, response) {
  const build = BUILD.exec(await response.clone().text())?.[1]
  if (!build) return
  const name = `spliit-${build}`
  const others = (await caches.keys()).filter((key) => key !== FIXED && key !== name)
  await Promise.all(others.map((key) => caches.delete(key)))
  await (await caches.open(name)).put(request, response)
}

async function page(event) {
  try {
    const response = await fetch(event.request)
    if (response.ok) event.waitUntil(keepPage(event.request, response.clone()))
    return response
  } catch (error) {
    const kept = (await caches.match(event.request)) ?? (await caches.match(OFFLINE))
    if (kept) return kept
    throw error
  }
}

async function buildFile(event, build) {
  const kept = await caches.match(event.request)
  if (kept) return kept
  const response = await fetch(event.request)
  // The server marks what is really of this build. A page of an older one gets today's files, which are not kept.
  if (response.ok && response.headers.get('cache-control')?.includes('immutable')) {
    const copy = response.clone()
    event.waitUntil(caches.open(`spliit-${build}`).then((cache) => cache.put(event.request, copy)))
  }
  return response
}

async function picture(event) {
  const cache = await caches.open(FIXED)
  const kept = await cache.match(event.request)
  const fresh = fetch(event.request).then(async (response) => {
    if (response.ok) await cache.put(event.request, response.clone())
    return response
  })
  if (!kept) return fresh
  event.waitUntil(fresh.catch(() => {}))
  return kept
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  const build = BUILD.exec(url.pathname)?.[1]
  if (build) event.respondWith(buildFile(event, build))
  else if (request.mode === 'navigate') {
    // A file to download is not a page.
    if (!url.pathname.includes('/export/')) event.respondWith(page(event))
  } else if (request.destination === 'image' || ALWAYS.includes(url.pathname)) event.respondWith(picture(event))
})
