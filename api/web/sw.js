// OCD : service worker (permet l'installation et accélère les pages sur les connexions lentes)
// Principe : on essaie d'abord le réseau (pages toujours à jour) ; s'il est trop lent ou absent,
// on affiche la dernière version gardée sur le téléphone. Les données (API) ne sont jamais gardées.
var VERSION = "ocd-v2";
var COEUR = [
  "./", "index.html", "ocd.css", "ocd.js", "compte.html", "hors-ligne.html",
  "manifest.webmanifest", "icones/icone-192.png", "icones/icone-512.png",
  "icones/logo-icone.webp", "icones/logo-signature.webp"
];
var DELAI_RESEAU = 5000;   // au-delà de 5 s sans réponse, on prend la version gardée

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(VERSION).then(function (cache) {
      return Promise.all(COEUR.map(function (url) { return cache.add(url).catch(function () {}); }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (noms) {
      return Promise.all(noms.filter(function (n) { return n !== VERSION; }).map(function (n) { return caches.delete(n); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function estFichierDuSite(requete) {
  var url = new URL(requete.url);
  if (url.origin !== self.location.origin) return false;
  return requete.mode === "navigate" || /\.(html|css|js|png|webmanifest|webp|svg|ico)$/.test(url.pathname) || url.pathname === "/";
}

self.addEventListener("fetch", function (e) {
  var requete = e.request;
  if (requete.method !== "GET" || !estFichierDuSite(requete)) return;   // l'API et les photos passent normalement

  e.respondWith(
    new Promise(function (resolve) {
      var termine = false;
      var delai = setTimeout(function () {
        caches.match(requete, { ignoreSearch: true }).then(function (gardee) {
          if (gardee && !termine) { termine = true; resolve(gardee); }
        });
      }, DELAI_RESEAU);

      fetch(requete).then(function (reponse) {
        clearTimeout(delai);
        if (reponse && reponse.ok && reponse.type === "basic") {
          var copie = reponse.clone();
          caches.open(VERSION).then(function (cache) { cache.put(requete, copie); });
        }
        if (!termine) { termine = true; resolve(reponse); }
      }).catch(function () {
        clearTimeout(delai);
        if (termine) return;
        caches.match(requete, { ignoreSearch: true }).then(function (gardee) {
          if (gardee) return gardee;
          if (requete.mode === "navigate") return caches.match("hors-ligne.html");
          return Response.error();
        }).then(function (reponse) { termine = true; resolve(reponse); });
      });
    })
  );
});
