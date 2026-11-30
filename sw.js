// Canon Focus — Service Worker
// © 2026 Grégory Vandenbruggen — Tous droits réservés.
// ─────────────────────────────────────────────────────────────────────────────
// VERSIONS INDÉPENDANTES : index.html et beta.html ont chacun leur cache.
// Bumper l'une ne purge PAS l'autre.
//
// ⚠️ Rappel : le HTML est servi en RÉSEAU D'ABORD. Pour livrer une nouvelle
// version d'une page il n'y a RIEN à changer ici — le push suffit.
// On ne bumpe que pour FORCER une purge du cache local (migration de
// structure localStorage, cache corrompu, version figée chez un testeur).
// ─────────────────────────────────────────────────────────────────────────────
const VERSION_INDEX  = 'v5.3.4';   // ← bump = purge chez les utilisateurs d'index.html
const VERSION_BETA   = 'v5.2.3';   // ← bump = purge chez les bêta-testeurs uniquement
const VERSION_ASSETS = 'v2';       // autres ressources same-origin (rarement bumpé)

const CACHE_INDEX  = 'tcl-focus-index-'  + VERSION_INDEX;
const CACHE_BETA   = 'tcl-focus-beta-'   + VERSION_BETA;
const CACHE_ASSETS = 'tcl-focus-assets-' + VERSION_ASSETS;
const IMG_CACHE    = 'tcl-focus-images-v1'; // jamais purgé aux montées de version

// Caches conservés à l'activation : tout le reste est supprimé
const KEEP_CACHES = [CACHE_INDEX, CACHE_BETA, CACHE_ASSETS, IMG_CACHE];

const HTML_TIMEOUT_MS = 4000;              // au-delà, on sert la copie locale (réseau faible)
// Dossier du site, déduit de l'adresse du service worker : fonctionne à n'importe quelle adresse
const BASE = new URL('./', self.location).pathname;
const BASE_SANS = BASE.replace(/\/$/, '');
const PAGE_INDEX = BASE + 'index.html';
const PAGE_BETA  = BASE + 'beta.html';
const URLS_TO_CACHE = [PAGE_INDEX, PAGE_BETA];

// Une seule clé de cache par page (sans paramètres, le dossier seul = index.html)
function htmlKey(url) {
  var u = new URL(url);
  var p = u.pathname;
  if (p === BASE_SANS || p === BASE) p = PAGE_INDEX;
  return u.origin + p;
}

// Chaque page va dans SON cache : c'est ce qui rend les versions indépendantes
function cacheNameForPath(pathname) {
  return pathname === PAGE_BETA ? CACHE_BETA : CACHE_INDEX;
}
function cacheNameForUrl(url) {
  return cacheNameForPath(new URL(htmlKey(url)).pathname);
}

function isHTMLRequest(req) {
  if (req.mode === 'navigate') return true;
  var p = new URL(req.url).pathname;
  return p === BASE_SANS || p === BASE ||
         p === PAGE_INDEX || p === PAGE_BETA;
}

// Contourne le cache du navigateur ET celui du CDN GitHub Pages
function freshFetch(url) {
  var u = new URL(url);
  u.searchParams.set('_sw', Date.now());
  return fetch(u.toString(), { cache: 'no-store', credentials: 'same-origin' });
}

// v5.4 : en-tête seul (quelques octets) : sert à savoir si la page a changé sans la retélécharger
function freshHead(url) {
  var u = new URL(url);
  u.searchParams.set('_sw', Date.now());
  return fetch(u.toString(), { method: 'HEAD', cache: 'no-store', credentials: 'same-origin' });
}

// Réponse HTML "propre" (sans URL ni redirection d'origine) : évite les erreurs Safari
// v5.4 : l'empreinte (ETag) de la version gardée est notée dans X-Focus-Etag
function htmlResponse(text, etag) {
  var h = { 'Content-Type': 'text/html; charset=utf-8' };
  if (etag) h['X-Focus-Etag'] = etag;
  return new Response(text, { status: 200, headers: h });
}

function notifyClients(msg) {
  return self.clients.matchAll({ includeUncontrolled: true, type: 'window' }).then(function(cs) {
    cs.forEach(function(c) { c.postMessage(msg); });
  });
}

// ── Install : télécharge les pages en contournant tous les caches ─────────────
self.addEventListener('install', function(e) {
  self.skipWaiting();
  e.waitUntil(
    Promise.all(URLS_TO_CACHE.map(function(path) {
      return caches.open(cacheNameForPath(path)).then(function(cache) {
        return freshFetch(self.location.origin + path).then(function(r) {
          if (!r || !r.ok) return;
          return r.text().then(function(t) { return cache.put(self.location.origin + path, htmlResponse(t, r.headers.get('etag'))); });
        }).catch(function() {});
      });
    }))
  );
});

// ── Activate : supprime uniquement les caches qui ne sont plus référencés ────
// Bumper VERSION_BETA ne supprime QUE l'ancien cache beta : les utilisateurs
// d'index.html gardent leur copie hors ligne intacte.
self.addEventListener('activate', function(e) {
  e.waitUntil(
    caches.keys().then(function(keys) {
      return Promise.all(keys.map(function(key) {
        // v5.3 : ne touche qu'aux caches de CETTE appli (Canon et TCL partagent l'adresse focus-appli.github.io)
        if (key.indexOf('tcl-focus-') === 0 && KEEP_CACHES.indexOf(key) === -1) return caches.delete(key);
      }));
    }).then(function() { return self.clients.claim(); })
  );
});

// ── Messages de l'application ───────────────────────────────────────────────
self.addEventListener('message', function(e) {
  if (!e.data) return;

  if (e.data.type === 'SKIP_WAITING') { self.skipWaiting(); return; }
  if (e.data.type === 'GET_VERSION') {
    if (e.ports && e.ports[0]) {
      e.ports[0].postMessage({
        version: 'index ' + VERSION_INDEX + ' / beta ' + VERSION_BETA,
        cache: CACHE_INDEX + ' | ' + CACHE_BETA
      });
    }
    return;
  }

  if (e.data.type !== 'PRECACHE_IMAGES' || !Array.isArray(e.data.urls)) return;
  e.waitUntil(caches.open(IMG_CACHE).then(function(cache) {
    var done = 0, added = 0;
    return Promise.all(e.data.urls.map(function(u) {
      return cache.match(u).then(function(hit) {
        if (hit) { done++; return; }
        return fetch(u, { mode: 'no-cors' }).then(function(r) {
          // status 0 = réponse opaque (cross-origin) : il FAUT la garder quand même
          if (r && (r.status === 200 || r.type === 'opaque')) { done++; added++; return cache.put(u, r); }
        }).catch(function() {});
      });
    })).then(function() {
      // Purge des images qui n'appartiennent plus à aucune formation
      return cache.keys().then(function(keys) {
        return Promise.all(keys.map(function(req) {
          if (req.url.indexOf('lh3.googleusercontent.com') > -1 && e.data.urls.indexOf(req.url) === -1) {
            return cache.delete(req);
          }
        }));
      });
    }).then(function() {
      return notifyClients({ type: 'IMAGES_CACHED', ok: done, total: e.data.urls.length, added: added });
    });
  }));
});

// ── HTML : RÉSEAU D'ABORD (version la plus récente dès qu'on est en ligne) ────
// Renvoie { response, background } : background garde le SW en vie
// le temps de mettre à jour le cache, même si la page a été servie depuis le cache.
function handleHTML(req) {
  var key = htmlKey(req.url);
  var isNavigate = req.mode === 'navigate';
  var resolveBg;
  var background = new Promise(function(r) { resolveBg = r; });

  var response = caches.open(cacheNameForUrl(req.url)).then(function(cache) {
    return cache.match(key).then(function(cached) {
      var servedFromCache = false;
      // Lu tout de suite : la copie locale pourra ensuite être envoyée à la page
      var oldTextP = cached ? cached.clone().text().catch(function() { return null; }) : Promise.resolve(null);

      // v5.4 : simple vérification de mise à jour (pas une navigation) avec une copie dont on connaît
      // l'empreinte → on demande d'abord l'en-tête ; page inchangée = rien à télécharger (avant : ~320 Ko)
      var etagLocal = cached ? (cached.headers.get('X-Focus-Etag') || '') : '';
      var etagNet = '', INCHANGE = {};
      var demande = (!isNavigate && etagLocal)
        ? freshHead(req.url).then(function(h) {
            var e = (h && h.ok) ? (h.headers.get('etag') || '') : '';
            return (e && e === etagLocal) ? INCHANGE : freshFetch(req.url);
          }, function() { return freshFetch(req.url); })
        : freshFetch(req.url);
      var network = demande.then(function(r) {
        if (r === INCHANGE) return INCHANGE;
        if (!r || !r.ok) throw new Error('HTTP ' + (r && r.status));
        etagNet = r.headers.get('etag') || '';
        return r.text();
      }).then(function(newText) {
        if (newText === INCHANGE) { resolveBg(); return cached.clone(); }
        oldTextP.then(function(oldText) {
          var changed = oldText !== null && oldText !== newText;
          return cache.put(key, htmlResponse(newText, etagNet)).then(function() {
            // On prévient l'app seulement si elle affiche une ancienne version :
            // - vérification lancée par l'app (pas une navigation)
            // - ou page servie depuis le cache car le réseau était trop lent
            if (changed && (!isNavigate || servedFromCache)) return notifyClients({ type: 'UPDATE_AVAILABLE' });
          });
        }).catch(function() {}).then(function() { resolveBg(); });
        return htmlResponse(newText, etagNet);
      });
      network.catch(function() { resolveBg(); });

      if (!cached) {
        // Pas de copie locale : on attend le réseau, sinon index.html en secours
        return network.catch(function() {
          return caches.open(CACHE_INDEX).then(function(ic) {
            return ic.match(self.location.origin + PAGE_INDEX);
          }).then(function(fb) {
            return fb || new Response('Hors ligne', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
          });
        });
      }

      // Copie locale disponible : réseau prioritaire, mais pas plus de HTML_TIMEOUT_MS
      var timeout = new Promise(function(resolve) {
        setTimeout(function() { resolve('timeout'); }, HTML_TIMEOUT_MS);
      });
      return Promise.race([network.catch(function() { return 'error'; }), timeout]).then(function(res) {
        if (res === 'timeout' || res === 'error') {
          servedFromCache = true;
          return cached;
        }
        return res;
      });
    });
  }).catch(function(err) {
    resolveBg();
    return fetch(req);
  });

  return { response: response, background: background };
}

// ── Fetch ────────────────────────────────────────────────────────────────────
self.addEventListener('fetch', function(e) {
  if (e.request.method !== 'GET') return;
  var url = e.request.url;

  // Laisser passer les appels Apps Script / Google
  if (url.indexOf('script.google.com') > -1 ||
      url.indexOf('script.googleusercontent.com') > -1 ||
      url.indexOf('googleapis.com') > -1 ||
      url.indexOf('gstatic.com') > -1 ||
      url.indexOf('fonts.') > -1) return;

  // Le sw.js lui-même n'est jamais servi depuis le cache
   if (url.indexOf(BASE + 'sw.js') > -1) return;

  // Manifestes : toujours lus sur le réseau (sinon Chrome installe l'appli avec un ancien réglage, ex. orientation)
  if (/manifest[^\/]*\.json/.test(url)) return;

  // Images de formation hébergées sur Drive : cache permanent, cache-first
  if (url.indexOf('lh3.googleusercontent.com') > -1 || url.indexOf('drive.google.com/thumbnail') > -1) {
    e.respondWith(
      caches.open(IMG_CACHE).then(function(cache) {
        return cache.match(e.request).then(function(cached) {
          if (cached) return cached;
          return fetch(e.request).then(function(r) {
            if (r && (r.status === 200 || r.type === 'opaque')) cache.put(e.request, r.clone());
            return r;
          }).catch(function() { return cached; });
        });
      })
    );
    return;
  }

  // Pages de l'application : réseau d'abord
  if (isHTMLRequest(e.request) && url.indexOf(self.location.origin) === 0) {
    var h = handleHTML(e.request);
    e.respondWith(h.response);
    e.waitUntil(h.background);
    return;
  }

  // Autres ressources du site : cache partagé + rafraîchissement en arrière-plan
  if (url.indexOf(self.location.origin) !== 0) return;
  e.respondWith(
    caches.open(CACHE_ASSETS).then(function(cache) {
      return cache.match(e.request).then(function(cached) {
        var networkFetch = fetch(e.request).then(function(r) {
          if (r && r.status === 200) cache.put(e.request, r.clone());
          return r;
        }).catch(function() { return cached; });
        return cached || networkFetch;
      });
    })
  );
});
