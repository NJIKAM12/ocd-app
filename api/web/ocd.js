// OCD : fonctions communes à toutes les pages (connexion, appels à l’API, photos, affichage)
var OCD = (function () {
  "use strict";

  // Adresse de l’API :
  //  - site ouvert sur localhost:3000 ou sur Internet (hébergé) : même adresse que la page ;
  //  - page ouverte avec Live Server ou en fichier : l’API locale (node index.js).
  var LOCAL = location.protocol === "file:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
  var API = (location.protocol === "file:" || (LOCAL && location.port !== "3000")) ? "http://localhost:3000" : "";

  var LOGOS = {
    icone: "icones/logo-icone.webp",
    signature: "icones/logo-signature.webp",
    favicon: "icones/icone-192.png"
  };
  var AVATAR_VIDE = "data:image/svg+xml;utf8," + encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' fill='#eaf4ff'/>" +
    "<circle cx='50' cy='38' r='18' fill='#b7d3f5'/><path d='M14 94c4-22 20-32 36-32s32 10 36 32z' fill='#b7d3f5'/></svg>");

  // ---------- Petits outils ----------

  // Crée un élément : el("div", { class: "x", texte: "Bonjour" }, enfant1, enfant2)
  function el(balise, proprietes) {
    var n = document.createElement(balise);
    if (proprietes) {
      Object.keys(proprietes).forEach(function (k) {
        var v = proprietes[k];
        if (v === null || v === undefined || v === false) return;
        if (k === "class") n.className = v;
        else if (k === "texte") n.textContent = v;
        else if (k.indexOf("on") === 0) n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? "" : v);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var enfant = arguments[i];
      if (Array.isArray(enfant)) enfant.forEach(function (e) { if (e) n.append(e); });
      else if (enfant) n.append(enfant);
    }
    return n;
  }

  function lire(cle) { try { return localStorage.getItem(cle); } catch (e) { return null; } }
  function ecrire(cle, valeur) {
    try { if (valeur === null) localStorage.removeItem(cle); else localStorage.setItem(cle, valeur); } catch (e) {}
  }

  function ilYa(iso) {
    var s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (!isFinite(s) || s < 60) return "à l’instant";
    var m = Math.floor(s / 60);
    if (m < 60) return "il y a " + m + " min";
    var h = Math.floor(m / 60);
    if (h < 24) return "il y a " + h + " h";
    var j = Math.floor(h / 24);
    if (j < 7) return "il y a " + j + " j";
    return new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
  }

  function lienWhatsApp(numero) {
    var chiffres = String(numero || "").replace(/\D/g, "");
    return chiffres.length >= 8 && chiffres.length <= 15 ? "https://wa.me/" + chiffres : null;
  }

  function lieuTexte(x) {
    return [x.ville, x.pays_nom].filter(Boolean).join(", ");
  }

  // ---------- Application installable (PWA) ----------

  var evenementInstall = null;
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    evenementInstall = e;
    document.dispatchEvent(new Event("ocd-installable"));
  });
  window.addEventListener("appinstalled", function () {
    evenementInstall = null;
    document.dispatchEvent(new Event("ocd-installee"));
  });
  function dejaInstallee() {
    return (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone === true;
  }
  function iphone() { return /iphone|ipad|ipod/i.test(navigator.userAgent); }
  function peutInstaller() { return !!evenementInstall; }
  function installer() {
    if (!evenementInstall) return Promise.resolve(false);
    var e = evenementInstall;
    evenementInstall = null;
    e.prompt();
    return e.userChoice.then(function (c) { return c.outcome === "accepted"; });
  }

  // Le service worker garde les pages sur le téléphone : chargement plus rapide et message clair hors connexion
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () {});
    });
  }

  // ---------- Logos de la page ----------

  function logos() {
    document.querySelectorAll("[data-ocd]").forEach(function (img) {
      var nom = img.getAttribute("data-ocd");
      if (LOGOS[nom]) img.src = LOGOS[nom];
    });
    if (!document.querySelector("link[rel=icon]")) {
      document.head.appendChild(el("link", { rel: "icon", type: "image/png", href: LOGOS.favicon }));
    }
  }

  // ---------- Appels à l’API ----------

  async function appeler(chemin, options) {
    var reponse;
    var reglages = Object.assign({}, options);
    if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) reglages.signal = AbortSignal.timeout(20000);
    try {
      reponse = await fetch(API + chemin, reglages);
    } catch (e) {
      throw new Error(LOCAL
        ? "Impossible de joindre l’API. Vérifiez qu’elle est lancée : dans le terminal, tapez node index.js."
        : "Impossible de joindre le serveur. Vérifiez votre connexion internet, puis réessayez.");
    }
    var donnees = {};
    try { donnees = await reponse.json(); } catch (e) {}
    if (!reponse.ok) {
      var message = donnees.erreur || "Une erreur est survenue.";
      if (reponse.status === 404 && !donnees.erreur) {
        message = LOCAL ? "L’API n’est pas à jour. Dans le terminal : Ctrl + C, puis node index.js."
                        : "Cette page n’existe pas ou le serveur est en cours de mise à jour. Réessayez dans une minute.";
      }
      var erreur = new Error(message);
      erreur.statut = reponse.status;
      throw erreur;
    }
    return donnees;
  }

  function envoyerJson(methode, corps) {
    return { method: methode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(corps) };
  }

  // ---------- Session (connexion) ----------

  var CLE_JETON = "ocd_token";
  var CLE_RENOUV = "ocd_renouv";

  function enregistrerSession(jeton, renouvellement) {
    ecrire(CLE_JETON, jeton || null);
    if (renouvellement) ecrire(CLE_RENOUV, renouvellement);
  }
  function deconnecter() { ecrire(CLE_JETON, null); ecrire(CLE_RENOUV, null); }
  function estConnecte() {
    if (lire(CLE_RENOUV)) return true;
    var jeton = lire(CLE_JETON);
    if (jeton && !expireBientot(jeton)) return true;
    if (jeton) deconnecter();            // ancienne session expirée : on la retire
    return false;
  }

  function erreurSession() {
    var e = new Error("Votre session a expiré. Reconnectez-vous.");
    e.statut = 401;
    return e;
  }

  function expireBientot(jeton) {
    try {
      var charge = JSON.parse(atob(jeton.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      return charge.exp * 1000 - Date.now() < 60000;
    } catch (e) { return true; }
  }

  var renouvellementEnCours = null;
  function renouveler() {
    if (renouvellementEnCours) return renouvellementEnCours;
    var r = lire(CLE_RENOUV);
    if (!r) return Promise.reject(erreurSession());
    renouvellementEnCours = appeler("/rafraichir", envoyerJson("POST", { refresh_token: r }))
      .then(function (d) { enregistrerSession(d.token, d.refresh_token); return d.token; })
      .catch(function (e) { if (e.statut === 401) deconnecter(); throw e; })
      .finally(function () { renouvellementEnCours = null; });
    return renouvellementEnCours;
  }

  async function obtenirJeton() {
    var jeton = lire(CLE_JETON);
    if (jeton && !expireBientot(jeton)) return jeton;
    if (lire(CLE_RENOUV)) return renouveler();
    deconnecter();
    throw erreurSession();
  }

  // Appel avec connexion : prolonge la session automatiquement si elle a expiré
  async function appelerAuth(chemin, options) {
    for (var essai = 0; essai < 2; essai++) {
      var jeton = essai === 0 ? await obtenirJeton() : await renouveler();
      var o = Object.assign({}, options);
      o.headers = Object.assign({}, options && options.headers, { Authorization: "Bearer " + jeton });
      try {
        return await appeler(chemin, o);
      } catch (e) {
        if (e.statut !== 401 || essai === 1 || !lire(CLE_RENOUV)) throw e;
      }
    }
  }

  // ---------- Photos : réduction et envoi ----------

  var configMemo = null;
  async function config() {
    if (!configMemo) configMemo = await appeler("/config");
    return configMemo;
  }

  // Réduit une image (JPEG). carre : recadre au centre en carré (photo de profil).
  function reduireImage(fichier, reglages) {
    var r = Object.assign({ max: 1280, carre: false, qualite: 0.8 }, reglages);
    return new Promise(function (resolve, reject) {
      var lecteur = new FileReader();
      lecteur.onerror = function () { reject(new Error("Lecture de l’image impossible.")); };
      lecteur.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error("Ce fichier n’est pas une image lisible.")); };
        img.onload = function () {
          var sx = 0, sy = 0, sl = img.width, sh = img.height;
          if (r.carre) {
            var cote = Math.min(img.width, img.height);
            sx = (img.width - cote) / 2; sy = (img.height - cote) / 2; sl = cote; sh = cote;
          }
          var echelle = Math.min(1, r.max / Math.max(sl, sh));
          var largeur = Math.max(1, Math.round(sl * echelle));
          var hauteur = Math.max(1, Math.round(sh * echelle));
          var canvas = document.createElement("canvas");
          canvas.width = largeur; canvas.height = hauteur;
          var ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, largeur, hauteur);
          ctx.drawImage(img, sx, sy, sl, sh, 0, 0, largeur, hauteur);
          canvas.toBlob(function (blob) {
            if (blob) resolve(blob); else reject(new Error("Compression impossible."));
          }, "image/jpeg", r.qualite);
        };
        img.src = lecteur.result;
      };
      lecteur.readAsDataURL(fichier);
    });
  }

  // Envoie une photo dans le stockage Supabase ; renvoie son adresse publique
  async function televerser(bucket, chemin, blob) {
    var cfg = await config();
    var jeton = await obtenirJeton();
    var reponse;
    try {
      reponse = await fetch(cfg.supabase_url + "/storage/v1/object/" + bucket + "/" + chemin, {
        method: "POST",
        headers: { apikey: cfg.supabase_key, Authorization: "Bearer " + jeton, "Content-Type": "image/jpeg", "x-upsert": "true" },
        body: blob
      });
    } catch (e) {
      throw new Error("Impossible d’envoyer la photo. Vérifiez votre connexion.");
    }
    if (!reponse.ok) {
      var session = reponse.status === 401 || reponse.status === 403;
      var erreur = new Error(session ? "Votre session a expiré. Reconnectez-vous." : "L’envoi de la photo a échoué.");
      erreur.statut = session ? 401 : reponse.status;
      throw erreur;
    }
    return cfg.supabase_url + "/storage/v1/object/public/" + bucket + "/" + chemin;
  }

  // Efface une photo du stockage (sans bloquer si ça échoue)
  async function supprimerPhoto(urlPublique) {
    try {
      var cfg = await config();
      var repere = "/storage/v1/object/public/";
      var i = urlPublique.indexOf(repere);
      if (i < 0) return;
      var jeton = await obtenirJeton();
      await fetch(cfg.supabase_url + "/storage/v1/object/" + urlPublique.slice(i + repere.length).split("?")[0], {
        method: "DELETE",
        headers: { apikey: cfg.supabase_key, Authorization: "Bearer " + jeton }
      });
    } catch (e) {}
  }

  // ---------- Affichage commun ----------

  function avatar(url, taille) {
    var ok = typeof url === "string" && /^https?:\/\//.test(url);
    return el("img", { class: "avatar" + (taille ? " " + taille : ""), src: ok ? url : AVATAR_VIDE, alt: "", loading: "lazy" });
  }

  function agrandir(url) {
    var fermer = function () {
      fond.remove();
      document.removeEventListener("keydown", surTouche);
    };
    var surTouche = function (e) { if (e.key === "Escape") fermer(); };
    var fond = el("div", { class: "agrandi", onclick: fermer, role: "dialog", "aria-label": "Photo agrandie" },
      el("img", { src: url, alt: "Photo agrandie" }),
      el("button", { type: "button", "aria-label": "Fermer", texte: "×" }));
    document.addEventListener("keydown", surTouche);
    document.body.appendChild(fond);
  }

  function galerie(urls) {
    var liste = Array.isArray(urls) ? urls : [];
    var rang = el("div", { class: "galerie" });
    liste.forEach(function (u, i) {
      rang.appendChild(el("img", {
        src: u, alt: "Réalisation, photo " + (i + 1), loading: "lazy", decoding: "async",
        onclick: function () { agrandir(u); }
      }));
    });
    var boite = el("div", { class: "galerie-boite" }, rang);
    if (liste.length > 1) boite.appendChild(el("span", { class: "galerie-compte", texte: liste.length + " photos" }));
    return boite;
  }

  // Une publication. options : { auteur: true/false, actions: [éléments] }
  function carteRealisation(r, options) {
    var o = Object.assign({ auteur: true, actions: [] }, options);
    var carte = el("article", { class: "post" });

    if (o.auteur) {
      var lien = "prestataire.html?id=" + encodeURIComponent(r.prestataire_id);
      carte.appendChild(el("div", { class: "post-tete" },
        el("a", { href: lien, "aria-label": "Voir le profil de " + r.nom_affiche }, avatar(r.photo_profil)),
        el("div", { class: "post-qui" },
          el("a", { class: "post-nom", href: lien, texte: r.nom_affiche }),
          el("div", { class: "post-sous", texte: [r.metiers, lieuTexte(r)].filter(Boolean).join(" · ") })),
        el("span", { class: "post-date", texte: ilYa(r.cree_le) })));
    } else {
      carte.appendChild(el("div", { class: "post-date-seule", texte: ilYa(r.cree_le) }));
    }

    if (r.photos && r.photos.length) carte.appendChild(galerie(r.photos));
    if (r.commentaire) carte.appendChild(el("div", { class: "post-texte", texte: r.commentaire }));

    var actions = o.actions.slice();
    if (o.auteur) {
      actions.unshift(el("a", { class: "bouton clair", href: "prestataire.html?id=" + encodeURIComponent(r.prestataire_id), texte: "Voir le profil" }));
      var wa = lienWhatsApp(r.whatsapp);
      if (wa) actions.push(el("a", { class: "bouton whatsapp", href: wa, target: "_blank", rel: "noopener noreferrer", texte: "WhatsApp" }));
    }
    if (actions.length) carte.appendChild(el("div", { class: "post-actions" }, actions));
    return carte;
  }

  // Une ligne de résultat de recherche (cliquable)
  function carteResultat(p) {
    var infos = [];
    var lieu = lieuTexte(p);
    if (lieu) infos.push(lieu);
    if (p.distance_km !== null && p.distance_km !== undefined) infos.push(p.distance_km + " km");
    var texteNote = Number(p.note_moyenne) > 0 ? " " + p.note_moyenne + "/5 (" + p.nb_avis + ")" : " Nouveau";

    var nom = el("div", { class: "resultat-nom" }, p.nom_affiche);
    if (p.verifie) nom.appendChild(el("span", { class: "badge", texte: "Vérifié" }));
    if (p.zone === "monde") nom.appendChild(el("span", { class: "badge clair", texte: "Partout · à distance" }));

    return el("a", { class: "resultat", href: "prestataire.html?id=" + encodeURIComponent(p.id) },
      avatar(p.photo_url, "moyen"),
      el("div", { class: "resultat-texte" },
        nom,
        p.metiers ? el("div", { class: "resultat-metiers", texte: p.metiers }) : null,
        el("div", { class: "resultat-infos" }, infos.join(" · ") + (infos.length ? " · " : ""), el("span", { class: "etoile", texte: "★" }), texteNote)),
      el("span", { class: "fleche", "aria-hidden": "true", texte: "›" }));
  }

  // Carte « connectez-vous » bien visible (session absente ou expirée)
  function invitationConnexion(titre) {
    return el("div", {},
      el("strong", { texte: titre || "Connectez-vous pour continuer." }),
      el("p", { class: "aide", texte: "Si vous avez déjà un compte, choisissez « Me connecter » avec votre e-mail et votre mot de passe." }),
      el("a", { class: "bouton", href: "compte.html", texte: "Me connecter" }));
  }

  // ---------- Pays et villes ----------

  async function remplirPays(select, texteVide) {
    var liste = await appeler("/pays");
    select.replaceChildren(el("option", { value: "", texte: texteVide }));
    liste.forEach(function (p) { select.appendChild(el("option", { value: p.code, texte: p.nom })); });
    return liste;
  }

  // Propositions de villes pendant la frappe. recupererPays() renvoie le code du pays choisi.
  function autocompleteVille(champ, recupererPays, quandChoisie) {
    var boite = el("div", { class: "sugg", hidden: true, role: "listbox" });
    champ.parentElement.classList.add("zone-relative");
    champ.parentElement.appendChild(boite);
    var minuteur = null, numero = 0;

    function fermer() { boite.hidden = true; boite.replaceChildren(); }

    champ.addEventListener("input", function () {
      clearTimeout(minuteur);
      var q = champ.value.trim();
      if (q.length < 2) { fermer(); return; }
      minuteur = setTimeout(async function () {
        var mon = ++numero;
        try {
          var pays = recupererPays();
          var liste = await appeler("/villes?q=" + encodeURIComponent(q) + (pays ? "&pays=" + encodeURIComponent(pays) : ""));
          if (mon !== numero || champ.value.trim() !== q) return;
          boite.replaceChildren();
          if (liste.length === 0) {
            boite.appendChild(el("div", { class: "sugg-titre", texte: "Aucune ville trouvée. Essayez l’orthographe ou « Ma position »." }));
          }
          liste.forEach(function (v) {
            var sous = [v.region, v.pays_nom].filter(Boolean).join(", ");
            boite.appendChild(el("div", {
              class: "sugg-item", role: "option",
              onmousedown: function (e) { e.preventDefault(); },
              onclick: function () { champ.value = v.nom; fermer(); quandChoisie(v); }
            }, el("span", { texte: v.nom }), el("small", { texte: sous })));
          });
          boite.hidden = false;
        } catch (e) { fermer(); }
      }, 300);
    });
    document.addEventListener("click", function (e) {
      if (!boite.contains(e.target) && e.target !== champ) fermer();
    });
    return { fermer: fermer };
  }

  return {
    API: API, el: el, lire: lire, ecrire: ecrire, ilYa: ilYa, lienWhatsApp: lienWhatsApp, lieuTexte: lieuTexte,
    logos: logos, appeler: appeler, envoyerJson: envoyerJson,
    enregistrerSession: enregistrerSession, deconnecter: deconnecter, estConnecte: estConnecte,
    obtenirJeton: obtenirJeton, appelerAuth: appelerAuth,
    config: config, reduireImage: reduireImage, televerser: televerser, supprimerPhoto: supprimerPhoto,
    invitationConnexion: invitationConnexion,
    dejaInstallee: dejaInstallee, iphone: iphone, peutInstaller: peutInstaller, installer: installer,
    avatar: avatar, agrandir: agrandir, carteRealisation: carteRealisation, carteResultat: carteResultat,
    remplirPays: remplirPays, autocompleteVille: autocompleteVille
  };
})();

document.addEventListener("DOMContentLoaded", OCD.logos);
