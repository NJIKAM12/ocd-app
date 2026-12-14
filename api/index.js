// API OCD : comptes, profils prestataires, réalisations, recherche et fil d'actualité
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const cors = require('cors');
const limiteurModule = require('express-rate-limit');
const rateLimit = limiteurModule.rateLimit || limiteurModule;
const { Pool } = require('pg');
const { createClient } = require('@supabase/supabase-js');

// ---------- Vérifications au démarrage ----------

for (const nom of ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_KEY']) {
  if (!process.env[nom]) {
    console.error(`ERREUR : la ligne ${nom}=... est absente du fichier .env (dossier api).`);
    process.exit(1);
  }
}
const SUPABASE_URL = process.env.SUPABASE_URL.replace(/\/+$/, '');
const SITE_URL = (process.env.SITE_URL || 'http://localhost:3000').replace(/\/+$/, '');

// La clé SUPABASE_KEY est transmise aux pages web : elle doit être PUBLIQUE.
// On refuse de démarrer si c'est une clé secrète (sb_secret_... ou service_role).
function cleEstSecrete(cle) {
  if (cle.startsWith('sb_secret_')) return true;
  try {
    const charge = JSON.parse(Buffer.from(cle.split('.')[1], 'base64url').toString());
    return charge.role === 'service_role';
  } catch (e) {
    return false;
  }
}
if (cleEstSecrete(process.env.SUPABASE_KEY)) {
  console.error("ERREUR : SUPABASE_KEY est une clé SECRÈTE. Utilisez la clé PUBLIQUE (publishable / anon).");
  process.exit(1);
}

// ---------- Outils généraux ----------

const app = express();
if (process.env.RENDER || process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);   // derrière l'hébergeur
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});
app.use(cors());
app.use(express.json({ limit: '50kb' }));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 10,
  connectionTimeoutMillis: 8000,   // ne pas attendre indéfiniment si internet est coupé
  idleTimeoutMillis: 30000,
});
pool.on('error', (err) => console.error('Connexion à la base perdue :', err.message));

const supabase = createClient(SUPABASE_URL, process.env.SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, flowType: 'implicit' },
});

const limiteur = (minutes, limite, message) => rateLimit({
  windowMs: minutes * 60 * 1000,
  limit: limite,
  standardHeaders: true,
  legacyHeaders: false,
  message: { erreur: message },
});
const limiteComptes = limiteur(15, 40, "Trop de tentatives. Réessayez dans 15 minutes.");
const limitePublic = limiteur(1, 150, "Trop de requêtes. Patientez un instant.");
const limitePublication = limiteur(60, 60, "Trop de publications. Réessayez plus tard.");

// Coupure de réseau (internet absent, DNS en panne, service injoignable)
const CODES_RESEAU = new Set(['EAI_AGAIN', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH']);
const erreurReseau = (err) => !!err && (
  CODES_RESEAU.has(err.code) || err.status === 0 ||
  /fetch failed|getaddrinfo|network|timeout|AuthRetryableFetchError/i.test(String(err.message) + ' ' + String(err.name))
);
const MESSAGE_RESEAU = "Connexion impossible : vérifiez votre connexion internet, puis réessayez.";

// Enveloppe les routes : toute erreur imprévue devient une réponse claire
const route = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch((err) => {
    console.error(err.message);
    if (res.headersSent) return;
    if (erreurReseau(err)) return res.status(503).json({ erreur: MESSAGE_RESEAU });
    res.status(500).json({ erreur: "Erreur serveur." });
  });

const texte = (v, max) => String(v === null || v === undefined ? '' : v).trim().slice(0, max);
const nombre = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
const nombreOuNull = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const estIdentifiant = (v) => /^\d{1,15}$/.test(String(v));

// Numéro de téléphone : on retire espaces, points et tirets, puis on vérifie 8 à 15 chiffres.
// Renvoie le numéro nettoyé, '' s'il est vide, ou null s'il est invalide.
function nettoyerTelephone(brut) {
  const t = String(brut === null || brut === undefined ? '' : brut).replace(/[\s.\-]/g, '');
  if (t === '') return '';
  return /^\+?\d{8,15}$/.test(t) ? t : null;
}

// Texte sans accents, en minuscules, sans caractères spéciaux de recherche
const normaliser = (s) =>
  String(s === null || s === undefined ? '' : s)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[%_\\]/g, ' ').replace(/\s+/g, ' ').trim();

const echapper = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function modelePhoto(bucket, authId, fichier) {
  return new RegExp('^' + echapper(`${SUPABASE_URL}/storage/v1/object/public/${bucket}/${authId}/`) + fichier + '$');
}

// ---------- Pays d'Afrique ----------

const PAYS = [
  ['ZA', 'Afrique du Sud'], ['DZ', 'Algérie'], ['AO', 'Angola'], ['BJ', 'Bénin'], ['BW', 'Botswana'],
  ['BF', 'Burkina Faso'], ['BI', 'Burundi'], ['CM', 'Cameroun'], ['CV', 'Cap-Vert'], ['CF', 'Centrafrique'],
  ['KM', 'Comores'], ['CG', 'Congo'], ['CD', 'RD Congo'], ['CI', 'Côte d’Ivoire'], ['DJ', 'Djibouti'],
  ['EG', 'Égypte'], ['ER', 'Érythrée'], ['SZ', 'Eswatini'], ['ET', 'Éthiopie'], ['GA', 'Gabon'],
  ['GM', 'Gambie'], ['GH', 'Ghana'], ['GN', 'Guinée'], ['GW', 'Guinée-Bissau'], ['GQ', 'Guinée équatoriale'],
  ['KE', 'Kenya'], ['LS', 'Lesotho'], ['LR', 'Libéria'], ['LY', 'Libye'], ['MG', 'Madagascar'],
  ['MW', 'Malawi'], ['ML', 'Mali'], ['MA', 'Maroc'], ['MU', 'Maurice'], ['MR', 'Mauritanie'],
  ['MZ', 'Mozambique'], ['NA', 'Namibie'], ['NE', 'Niger'], ['NG', 'Nigéria'], ['UG', 'Ouganda'],
  ['RW', 'Rwanda'], ['ST', 'Sao Tomé-et-Principe'], ['SN', 'Sénégal'], ['SC', 'Seychelles'], ['SL', 'Sierra Leone'],
  ['SO', 'Somalie'], ['SD', 'Soudan'], ['SS', 'Soudan du Sud'], ['TZ', 'Tanzanie'], ['TD', 'Tchad'],
  ['TG', 'Togo'], ['TN', 'Tunisie'], ['ZM', 'Zambie'], ['ZW', 'Zimbabwe'],
];
const CODES_AFRIQUE = new Set(PAYS.map((p) => p[0]));
const NOMS_PAYS = new Map(PAYS);
NOMS_PAYS.set('ZZ', 'Autre pays (hors d’Afrique)');
const nomPays = (code) => NOMS_PAYS.get(code) || null;
const paysValide = (code) => NOMS_PAYS.has(code);

// ---------- Connexion requise ----------

async function authentifie(req, res, next) {
  const entete = req.headers.authorization || '';
  const token = entete.startsWith('Bearer ') ? entete.slice(7) : null;
  if (!token) {
    return res.status(401).json({ erreur: "Connexion requise." });
  }
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (erreurReseau(error)) {
      return res.status(503).json({ erreur: MESSAGE_RESEAU });
    }
    if (error || !data.user) {
      return res.status(401).json({ erreur: "Session invalide ou expirée. Reconnectez-vous." });
    }
    req.authId = data.user.id;
    next();
  } catch (err) {
    console.error(err.message);
    res.status(erreurReseau(err) ? 503 : 500).json({ erreur: erreurReseau(err) ? MESSAGE_RESEAU : "Erreur serveur." });
  }
}

// Crée la fiche utilisateur OCD si elle n'existe pas encore, sinon la retrouve
async function assurerUtilisateur(authId, email, nom, telephone) {
  const r = await pool.query(
    `INSERT INTO utilisateurs (auth_id, email, nom, telephone)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (auth_id) DO UPDATE SET email = EXCLUDED.email
     RETURNING id, nom, email, telephone, role`,
    [authId, email, nom, telephone || null]
  );
  return r.rows[0];
}

async function trouverPrestataire(authId) {
  const r = await pool.query(
    `SELECT p.id FROM prestataires p
     JOIN utilisateurs u ON u.id = p.utilisateur_id
     WHERE u.auth_id = $1`,
    [authId]
  );
  return r.rows[0] ? r.rows[0].id : null;
}

// ---------- Test ----------

app.get('/sante', (req, res) => {
  res.json({ message: "API OCD en marche" });
});

// ---------- Comptes ----------

// POST /inscription  { email, mot_de_passe, nom, telephone (facultatif) }
app.post('/inscription', limiteComptes, route(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const motDePasse = String(req.body.mot_de_passe || '');
  const nom = String(req.body.nom || '').trim();
  const telephone = nettoyerTelephone(req.body.telephone);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ erreur: "Adresse e-mail invalide." });
  }
  if (motDePasse.length < 8) {
    return res.status(400).json({ erreur: "Le mot de passe doit contenir au moins 8 caractères." });
  }
  if (nom.length < 2 || nom.length > 100) {
    return res.status(400).json({ erreur: "Le nom doit contenir entre 2 et 100 caractères." });
  }
  if (telephone === null) {
    return res.status(400).json({ erreur: "Numéro de téléphone invalide." });
  }

  try {
    const { data, error } = await supabase.auth.signUp({ email, password: motDePasse });
    if (error) {
      console.error(error.message);
      if (erreurReseau(error)) return res.status(503).json({ erreur: MESSAGE_RESEAU });
      if (error.code === 'user_already_exists') {
        return res.status(409).json({ erreur: "Un compte existe déjà avec cet e-mail." });
      }
      return res.status(400).json({ erreur: "Inscription impossible. Vérifiez vos informations." });
    }
    if (!data.user) {
      return res.status(500).json({ erreur: "Erreur serveur." });
    }

    const utilisateur = await assurerUtilisateur(data.user.id, email, nom, telephone);
    res.status(201).json({
      utilisateur,
      token: data.session ? data.session.access_token : null,
      refresh_token: data.session ? data.session.refresh_token : null,
      message: data.session
        ? "Compte créé."
        : "Compte créé. Confirmez votre e-mail avant de vous connecter.",
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ erreur: "Cet e-mail ou ce numéro est déjà utilisé." });
    }
    throw err;
  }
}));

// POST /connexion  { email, mot_de_passe }
app.post('/connexion', limiteComptes, route(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const motDePasse = String(req.body.mot_de_passe || '');

  const { data, error } = await supabase.auth.signInWithPassword({ email, password: motDePasse });
  if (erreurReseau(error)) {
    console.error(error.message);
    return res.status(503).json({ erreur: MESSAGE_RESEAU });
  }
  if (error || !data.session) {
    return res.status(401).json({ erreur: "E-mail ou mot de passe incorrect." });
  }
  const u = data.user;
  const utilisateur = await assurerUtilisateur(u.id, u.email, u.email.split('@')[0], null);
  res.json({
    token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    utilisateur,
  });
}));

// POST /rafraichir  { refresh_token } : prolonge la session sans redemander le mot de passe
app.post('/rafraichir', limiteComptes, route(async (req, res) => {
  const refresh = String(req.body.refresh_token || '');
  if (!refresh) {
    return res.status(400).json({ erreur: "Jeton manquant." });
  }
  const { data, error } = await supabase.auth.refreshSession({ refresh_token: refresh });
  if (erreurReseau(error)) {
    console.error(error.message);
    return res.status(503).json({ erreur: MESSAGE_RESEAU });
  }
  if (error || !data.session) {
    return res.status(401).json({ erreur: "Session expirée. Reconnectez-vous." });
  }
  res.json({ token: data.session.access_token, refresh_token: data.session.refresh_token });
}));

// POST /mot-de-passe-oublie  { email } : envoie un e-mail avec un lien de réinitialisation
app.post('/mot-de-passe-oublie', limiteComptes, route(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ erreur: "Adresse e-mail invalide." });
  }
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${SITE_URL}/reinitialiser.html`,
  });
  if (error) {
    console.error(error.message);
    if (erreurReseau(error)) return res.status(503).json({ erreur: MESSAGE_RESEAU });
    if (error.code === 'over_email_send_rate_limit' || error.status === 429) {
      return res.status(429).json({ erreur: "Trop de demandes pour le moment. Réessayez dans quelques minutes." });
    }
    if (error.code === 'email_address_not_authorized') {
      return res.status(502).json({ erreur: "L’envoi d’e-mails est encore en mode test : seules les adresses de l’équipe sont autorisées. Il faut brancher un service d’envoi (SMTP) dans Supabase." });
    }
    return res.status(502).json({ erreur: "L’e-mail n’a pas pu être envoyé. Réessayez plus tard." });
  }
  // Même réponse que le compte existe ou non (on ne révèle pas qui est inscrit)
  res.json({ message: "Si un compte existe avec cette adresse, un e-mail vient d’être envoyé. Pensez à regarder dans les courriers indésirables." });
}));

// POST /nouveau-mot-de-passe  { token, mot_de_passe } : choisit le nouveau mot de passe (lien reçu par e-mail)
app.post('/nouveau-mot-de-passe', limiteComptes, route(async (req, res) => {
  const token = texte(req.body.token, 4000);
  const motDePasse = String(req.body.mot_de_passe || '');
  if (!token) {
    return res.status(400).json({ erreur: "Lien invalide. Refaites une demande." });
  }
  if (motDePasse.length < 8 || motDePasse.length > 72) {
    return res.status(400).json({ erreur: "Le mot de passe doit contenir entre 8 et 72 caractères." });
  }

  let reponse;
  try {
    reponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      method: 'PUT',
      headers: {
        apikey: process.env.SUPABASE_KEY,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ password: motDePasse }),
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    console.error(err.message);
    return res.status(503).json({ erreur: MESSAGE_RESEAU });
  }

  if (!reponse.ok) {
    let d = {};
    try { d = await reponse.json(); } catch (e) {}
    const code = d.error_code || d.code;
    if (code === 'same_password') {
      return res.status(400).json({ erreur: "Choisissez un mot de passe différent de l’ancien." });
    }
    if (code === 'weak_password') {
      return res.status(400).json({ erreur: "Mot de passe trop faible. Ajoutez des lettres, des chiffres ou des symboles." });
    }
    console.error('Changement de mot de passe refusé :', reponse.status, code || d.msg || '');
    return res.status(400).json({ erreur: "Ce lien a expiré ou a déjà été utilisé. Refaites une demande de réinitialisation." });
  }
  res.json({ message: "Mot de passe modifié. Vous pouvez vous connecter." });
}));

// GET /moi  (connexion requise)
app.get('/moi', authentifie, route(async (req, res) => {
  const r = await pool.query(
    `SELECT u.id, u.nom, u.email, u.telephone, u.role, p.id AS prestataire_id
     FROM utilisateurs u
     LEFT JOIN prestataires p ON p.utilisateur_id = u.id
     WHERE u.auth_id = $1`,
    [req.authId]
  );
  if (!r.rows[0]) {
    return res.status(404).json({ erreur: "Utilisateur introuvable." });
  }
  res.json(r.rows[0]);
}));

// ---------- Réglages publics, pays, villes, métiers ----------

// GET /config : adresse du projet et clé PUBLIQUE (utilisées par les pages pour envoyer les photos)
app.get('/config', (req, res) => {
  res.json({ supabase_url: SUPABASE_URL, supabase_key: process.env.SUPABASE_KEY });
});

// GET /pays : la liste des pays d'Afrique
app.get('/pays', (req, res) => {
  const liste = PAYS.map(([code, nom]) => ({ code, nom }))
    .sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
  liste.push({ code: 'ZZ', nom: nomPays('ZZ') });
  res.json(liste);
});

// GET /villes?pays=CM&q=dou : propositions de villes (service Open-Meteo, résultats gardés 1 h)
const cacheVilles = new Map();
app.get('/villes', limitePublic, route(async (req, res) => {
  const q = texte(req.query.q, 60);
  const pays = texte(req.query.pays, 2).toUpperCase();
  if (q.length < 2) return res.json([]);
  if (pays && !paysValide(pays)) {
    return res.status(400).json({ erreur: "Pays invalide." });
  }

  const cle = `${pays}|${q.toLowerCase()}`;
  const memo = cacheVilles.get(cle);
  if (memo && Date.now() - memo.date < 3600 * 1000) return res.json(memo.liste);

  const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
  url.searchParams.set('name', q);
  url.searchParams.set('count', '15');
  url.searchParams.set('language', 'fr');
  url.searchParams.set('format', 'json');
  if (pays && pays !== 'ZZ') url.searchParams.set('countryCode', pays);

  let donnees;
  try {
    const reponse = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!reponse.ok) throw new Error('Service de villes : erreur ' + reponse.status);
    donnees = await reponse.json();
  } catch (err) {
    console.error(err.message);
    return res.status(502).json({ erreur: "Le service de villes ne répond pas. Réessayez dans un instant." });
  }

  const vus = new Set();
  const liste = [];
  for (const x of donnees.results || []) {
    if (!/^PPL/.test(x.feature_code || '')) continue;                 // villes et villages seulement
    if (!pays && !CODES_AFRIQUE.has(x.country_code)) continue;        // sans pays choisi : Afrique
    const cleVille = `${x.name}|${x.admin1 || ''}|${x.country_code}`;
    if (vus.has(cleVille)) continue;
    vus.add(cleVille);
    liste.push({
      nom: x.name,
      region: x.admin1 || null,
      pays_code: x.country_code || null,
      pays_nom: nomPays(x.country_code) || x.country || null,
      lat: x.latitude,
      lng: x.longitude,
    });
    if (liste.length >= 8) break;
  }
  if (cacheVilles.size > 500) cacheVilles.clear();
  cacheVilles.set(cle, { date: Date.now(), liste });
  res.json(liste);
}));

// GET /metiers?q=pl : tous les métiers qui commencent par ce texte (pour le formulaire de profil)
app.get('/metiers', limitePublic, route(async (req, res) => {
  const q = normaliser(texte(req.query.q, 40));
  const r = await pool.query(
    `SELECT c.id, c.nom
     FROM categories c
     WHERE NOT EXISTS (SELECT 1 FROM categories f WHERE f.parent_id = c.id)
       AND ($1::text = ''
            OR unaccent(lower(c.nom)) LIKE $1::text || '%'
            OR unaccent(lower(c.nom)) LIKE '% ' || $1::text || '%')
     ORDER BY c.nom
     LIMIT 20`,
    [q]
  );
  r.rows.sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
  res.json(r.rows);
}));

// GET /suggestions?q=pl : propositions pendant la frappe (métiers et prestataires dont un mot commence par q)
app.get('/suggestions', limitePublic, route(async (req, res) => {
  const q = normaliser(texte(req.query.q, 40));

  const metiers = await pool.query(
    `SELECT c.nom, COUNT(DISTINCT p.id)::int AS nb
     FROM categories c
     JOIN services s ON s.categorie_id = c.id AND s.actif
     JOIN prestataires p ON p.id = s.prestataire_id AND p.disponible
     WHERE $1::text = ''
        OR unaccent(lower(c.nom)) LIKE $1::text || '%'
        OR unaccent(lower(c.nom)) LIKE '% ' || $1::text || '%'
     GROUP BY c.id, c.nom
     ORDER BY (unaccent(lower(c.nom)) LIKE $1::text || '%') DESC, COUNT(DISTINCT p.id) DESC, c.nom
     LIMIT $2::int`,
    [q, q === '' ? 8 : 6]
  );

  let prestataires = [];
  if (q !== '') {
    const p = await pool.query(
      `SELECT p.id, p.nom_affiche, p.ville, p.photo_url
       FROM prestataires p
       WHERE p.disponible
         AND (unaccent(lower(p.nom_affiche)) LIKE $1::text || '%'
              OR unaccent(lower(p.nom_affiche)) LIKE '% ' || $1::text || '%')
       ORDER BY (unaccent(lower(p.nom_affiche)) LIKE $1::text || '%') DESC, p.note_moyenne DESC, p.nom_affiche
       LIMIT 4`,
      [q]
    );
    prestataires = p.rows;
  }
  res.json({ metiers: metiers.rows, prestataires });
}));

// ---------- Mon profil prestataire (connexion requise) ----------

const REGEX_METIER = /^[\p{L}\p{N}][\p{L}\p{N} '’\-&()]*$/u;
function nettoyerMetier(brut) {
  const s = String(brut === null || brut === undefined ? '' : brut).replace(/\s+/g, ' ').trim();
  if (s.length < 2 || s.length > 40 || !REGEX_METIER.test(s)) return null;
  return s.charAt(0).toLocaleUpperCase('fr') + s.slice(1);
}

// GET /mon-profil : mes informations et mon profil prestataire (ou null s'il n'existe pas encore)
app.get('/mon-profil', authentifie, route(async (req, res) => {
  const u = await pool.query(`SELECT id, nom, email FROM utilisateurs WHERE auth_id = $1`, [req.authId]);
  if (!u.rows[0]) {
    return res.status(404).json({ erreur: "Utilisateur introuvable." });
  }
  const p = await pool.query(
    `SELECT id, nom_affiche, description, ville, pays_code,
            ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lng,
            zone, rayon_km, whatsapp, photo_url, disponible, verifie
     FROM prestataires WHERE utilisateur_id = $1`,
    [u.rows[0].id]
  );
  let profil = null;
  if (p.rows[0]) {
    const m = await pool.query(
      `SELECT c.id, c.nom
       FROM services s JOIN categories c ON c.id = s.categorie_id
       WHERE s.prestataire_id = $1 AND s.actif
       ORDER BY s.id`,
      [p.rows[0].id]
    );
    profil = { ...p.rows[0], metiers: m.rows };
  }
  res.json({ auth_id: req.authId, utilisateur: u.rows[0], profil });
}));

// PUT /mon-profil : crée ou met à jour mon profil prestataire et mes métiers
app.put('/mon-profil', authentifie, limitePublication, route(async (req, res) => {
  const b = req.body || {};
  const nomAffiche = texte(b.nom_affiche, 80);
  const description = texte(b.description, 600);
  const ville = texte(b.ville, 60);
  const paysCode = texte(b.pays_code, 2).toUpperCase();
  const lat = nombre(b.lat);
  const lng = nombre(b.lng);
  const zone = texte(b.zone, 10);
  const whatsapp = nettoyerTelephone(b.whatsapp);
  const photoUrl = texte(b.photo_url, 300);
  const disponible = b.disponible !== false;
  const metiersBruts = Array.isArray(b.metiers) ? b.metiers : [];

  const erreur = (message) => res.status(400).json({ erreur: message });

  if (nomAffiche.length < 2) return erreur("Le nom affiché doit contenir au moins 2 caractères.");
  if (!paysValide(paysCode)) return erreur("Choisissez votre pays.");
  if (ville.length < 2) return erreur("Indiquez votre ville.");
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return erreur("Choisissez votre ville dans la liste proposée, ou utilisez votre position.");
  }
  if (!['local', 'pays', 'monde'].includes(zone)) return erreur("Choisissez où vous intervenez.");

  let rayonKm = 20;
  if (zone === 'local') {
    rayonKm = parseInt(b.rayon_km, 10);
    if (!Number.isInteger(rayonKm) || rayonKm < 1 || rayonKm > 1000) {
      return erreur("La distance de déplacement doit être comprise entre 1 et 1000 km.");
    }
  }
  if (whatsapp === null) return erreur("Numéro WhatsApp invalide.");

  if (photoUrl && !modelePhoto('profils', req.authId, 'profil\\.jpg(\\?v=\\d+)?').test(photoUrl)) {
    return erreur("Photo de profil invalide.");
  }

  const metiers = [];
  const vus = new Set();
  for (const brut of metiersBruts) {
    if (String(brut || '').trim() === '') continue;
    const m = nettoyerMetier(brut);
    if (!m) return erreur("Un métier est invalide : utilisez 2 à 40 lettres, chiffres, espaces ou tirets.");
    const cle = normaliser(m);
    if (!vus.has(cle)) { vus.add(cle); metiers.push(m); }
  }
  if (metiers.length < 1 || metiers.length > 5) return erreur("Indiquez entre 1 et 5 métiers.");

  const client = await pool.connect();
  try {
    const u = await client.query(`SELECT id FROM utilisateurs WHERE auth_id = $1`, [req.authId]);
    if (!u.rows[0]) {
      return res.status(404).json({ erreur: "Utilisateur introuvable." });
    }
    const utilisateurId = u.rows[0].id;

    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(7001)');   // évite deux métiers identiques créés en même temps

    // Métiers : on réutilise celui qui existe (sans tenir compte des accents), sinon on le crée
    const idsMetiers = [];
    for (const nom of metiers) {
      const trouve = await client.query(
        `SELECT id FROM categories WHERE unaccent(lower(nom)) = $1::text LIMIT 1`,
        [normaliser(nom)]
      );
      if (trouve.rows[0]) {
        idsMetiers.push(trouve.rows[0].id);
      } else {
        const cree = await client.query(`INSERT INTO categories (nom) VALUES ($1) RETURNING id`, [nom]);
        idsMetiers.push(cree.rows[0].id);
      }
    }

    const p = await client.query(
      `INSERT INTO prestataires
         (utilisateur_id, nom_affiche, description, ville, pays_code, position,
          zone, rayon_km, whatsapp, photo_url, disponible)
       VALUES ($1, $2, $3, $4, $5,
               ST_SetSRID(ST_MakePoint($6::float8, $7::float8), 4326)::geography,
               $8, $9, $10, $11, $12)
       ON CONFLICT (utilisateur_id) DO UPDATE SET
         nom_affiche = EXCLUDED.nom_affiche,
         description = EXCLUDED.description,
         ville = EXCLUDED.ville,
         pays_code = EXCLUDED.pays_code,
         position = EXCLUDED.position,
         zone = EXCLUDED.zone,
         rayon_km = EXCLUDED.rayon_km,
         whatsapp = EXCLUDED.whatsapp,
         photo_url = EXCLUDED.photo_url,
         disponible = EXCLUDED.disponible
       RETURNING id`,
      [utilisateurId, nomAffiche, description || null, ville, paysCode, lng, lat,
       zone, rayonKm, whatsapp || null, photoUrl || null, disponible]
    );
    const prestataireId = p.rows[0].id;

    // Métiers du prestataire : on active les choisis, on désactive les autres (rien n'est supprimé)
    await client.query(
      `UPDATE services SET actif = (categorie_id = ANY($2::int[])) WHERE prestataire_id = $1::bigint`,
      [prestataireId, idsMetiers]
    );
    await client.query(
      `INSERT INTO services (prestataire_id, categorie_id)
       SELECT $1::bigint, x
       FROM unnest($2::int[]) AS x
       WHERE NOT EXISTS (
         SELECT 1 FROM services s WHERE s.prestataire_id = $1::bigint AND s.categorie_id = x)`,
      [prestataireId, idsMetiers]
    );

    await client.query(
      `UPDATE utilisateurs SET role = 'prestataire' WHERE id = $1 AND role = 'client'`,
      [utilisateurId]
    );

    await client.query('COMMIT');
    res.json({ message: "Profil enregistré.", prestataire_id: prestataireId });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

// ---------- Réalisations (publications) ----------

// Liste de réalisations, de la plus récente à la plus ancienne (page suivante avec « avant »)
async function listerRealisations({ prestataireId = null, avant = null, limite = 8 }) {
  const r = await pool.query(
    `SELECT r.id, r.commentaire, r.cree_le,
            p.id AS prestataire_id, p.nom_affiche, p.photo_url AS photo_profil,
            p.ville, p.pays_code, p.whatsapp,
            COALESCE((SELECT json_agg(ph.url ORDER BY ph.ordre, ph.id)
                        FROM photos_realisation ph WHERE ph.realisation_id = r.id), '[]'::json) AS photos,
            (SELECT string_agg(c.nom, ' · ' ORDER BY c.nom)
               FROM services s JOIN categories c ON c.id = s.categorie_id
              WHERE s.prestataire_id = p.id AND s.actif) AS metiers
     FROM realisations r
     JOIN prestataires p ON p.id = r.prestataire_id
     WHERE ($1::bigint IS NULL OR r.prestataire_id = $1::bigint)
       AND ($2::bigint IS NULL OR r.id < $2::bigint)
     ORDER BY r.id DESC
     LIMIT $3::int`,
    [prestataireId, avant, limite]
  );
  return r.rows.map((x) => ({ ...x, pays_nom: nomPays(x.pays_code) }));
}

const curseur = (v) => (v !== undefined && estIdentifiant(v) ? String(v) : null);

// GET /fil?avant=123 : les réalisations de tout le monde, pour l'accueil
app.get('/fil', route(async (req, res) => {
  res.json(await listerRealisations({ avant: curseur(req.query.avant), limite: 6 }));
}));

// GET /prestataires/:id/realisations?avant=123 : les réalisations d'un prestataire
app.get('/prestataires/:id/realisations', route(async (req, res) => {
  if (!estIdentifiant(req.params.id)) return res.status(400).json({ erreur: "Identifiant invalide." });
  res.json(await listerRealisations({
    prestataireId: req.params.id, avant: curseur(req.query.avant), limite: 9,
  }));
}));

// GET /mes-realisations?avant=123 : mes propres publications (connexion requise)
app.get('/mes-realisations', authentifie, route(async (req, res) => {
  const prestataireId = await trouverPrestataire(req.authId);
  if (!prestataireId) return res.json([]);
  res.json(await listerRealisations({ prestataireId, avant: curseur(req.query.avant), limite: 10 }));
}));

// POST /realisations  { commentaire, photos: [adresses] } (connexion requise)
app.post('/realisations', authentifie, limitePublication, route(async (req, res) => {
  const prestataireId = await trouverPrestataire(req.authId);
  if (!prestataireId) {
    return res.status(403).json({ erreur: "Créez d’abord votre profil prestataire." });
  }
  const commentaire = texte(req.body.commentaire, 1000);
  const photos = Array.isArray(req.body.photos) ? req.body.photos.map((u) => texte(u, 300)) : [];
  if (photos.length < 1 || photos.length > 4) {
    return res.status(400).json({ erreur: "Ajoutez entre 1 et 4 photos." });
  }
  const modele = modelePhoto('realisations', req.authId, '[A-Za-z0-9_-]{1,60}\\.jpg');
  if (!photos.every((u) => modele.test(u))) {
    return res.status(400).json({ erreur: "Photo invalide." });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      `INSERT INTO realisations (prestataire_id, commentaire) VALUES ($1, $2) RETURNING id`,
      [prestataireId, commentaire || null]
    );
    const realisationId = r.rows[0].id;
    for (let i = 0; i < photos.length; i++) {
      await client.query(
        `INSERT INTO photos_realisation (realisation_id, url, ordre) VALUES ($1, $2, $3)`,
        [realisationId, photos[i], i]
      );
    }
    await client.query('COMMIT');
    res.status(201).json({ id: realisationId });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}));

// DELETE /realisations/:id (connexion requise) : renvoie les adresses des photos à effacer du stockage
app.delete('/realisations/:id', authentifie, route(async (req, res) => {
  if (!estIdentifiant(req.params.id)) return res.status(400).json({ erreur: "Identifiant invalide." });
  const photos = await pool.query(
    `SELECT ph.url
     FROM photos_realisation ph
     JOIN realisations r ON r.id = ph.realisation_id
     JOIN prestataires p ON p.id = r.prestataire_id
     JOIN utilisateurs u ON u.id = p.utilisateur_id
     WHERE r.id = $1::bigint AND u.auth_id = $2`,
    [req.params.id, req.authId]
  );
  const suppr = await pool.query(
    `DELETE FROM realisations r
     USING prestataires p, utilisateurs u
     WHERE r.id = $1::bigint AND p.id = r.prestataire_id
       AND u.id = p.utilisateur_id AND u.auth_id = $2`,
    [req.params.id, req.authId]
  );
  if (suppr.rowCount === 0) {
    return res.status(404).json({ erreur: "Publication introuvable." });
  }
  res.json({ photos: photos.rows.map((x) => x.url) });
}));

// ---------- Recherche et profils publics ----------

// GET /prestataires?q=plombier&lat=3.86&lng=11.51&pays=CM
//   q : mot libre (métier, nom, description), sans accent possible
//   lat, lng, pays : lieu du client (facultatifs) ; sans lieu, tous les prestataires sont proposés
app.get('/prestataires', route(async (req, res) => {
  const lat = nombre(req.query.lat);
  const lng = nombre(req.query.lng);
  const aPosition = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const pays = texte(req.query.pays, 2).toUpperCase();
  if (pays && !paysValide(pays)) {
    return res.status(400).json({ erreur: "Pays invalide." });
  }
  const q = normaliser(texte(req.query.q, 60));

  const r = await pool.query(
    `SELECT p.id, p.nom_affiche, p.ville, p.pays_code, p.zone, p.note_moyenne, p.nb_avis,
            p.verifie, p.photo_url,
            (SELECT string_agg(c.nom, ' · ' ORDER BY c.nom)
               FROM services s JOIN categories c ON c.id = s.categorie_id
              WHERE s.prestataire_id = p.id AND s.actif) AS metiers,
            CASE WHEN $1::float8 IS NULL THEN NULL
                 ELSE ROUND((ST_Distance(p.position,
                      ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326)::geography) / 1000)::numeric, 1)
            END AS distance_km
     FROM prestataires p
     WHERE p.disponible
       AND (
             ($1::float8 IS NULL AND $3::text IS NULL)
          OR p.zone = 'monde'
          OR (p.zone = 'pays' AND ($3::text IS NULL OR p.pays_code = $3::text))
          OR (p.zone = 'local' AND (
                 ($1::float8 IS NOT NULL AND ST_DWithin(p.position,
                     ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326)::geography,
                     (p.rayon_km * 1000)::float8))
              OR ($1::float8 IS NULL AND p.pays_code = $3::text)))
           )
       AND ($4::text IS NULL
            OR unaccent(lower(p.nom_affiche)) LIKE '%' || $4::text || '%'
            OR unaccent(lower(COALESCE(p.description, ''))) LIKE '%' || $4::text || '%'
            OR word_similarity($4::text, unaccent(lower(p.nom_affiche))) > 0.45
            OR EXISTS (
                 SELECT 1 FROM services s JOIN categories c ON c.id = s.categorie_id
                 WHERE s.prestataire_id = p.id AND s.actif
                   AND (unaccent(lower(c.nom)) LIKE '%' || $4::text || '%'
                        OR word_similarity($4::text, unaccent(lower(c.nom))) > 0.45)))
     ORDER BY distance_km NULLS LAST, p.note_moyenne DESC, p.id DESC
     LIMIT 30`,
    [aPosition ? lng : null, aPosition ? lat : null, pays || null, q.length >= 2 ? q : null]
  );
  res.json(r.rows.map((x) => ({ ...x, pays_nom: nomPays(x.pays_code) })));
}));

// GET /prestataires/:id : profil public (jamais de position exacte ni de téléphone privé)
app.get('/prestataires/:id', route(async (req, res) => {
  if (!estIdentifiant(req.params.id)) return res.status(400).json({ erreur: "Identifiant invalide." });
  const r = await pool.query(
    `SELECT p.id, p.nom_affiche, p.description, p.ville, p.pays_code, p.zone, p.rayon_km,
            p.photo_url, p.whatsapp, p.verifie, p.disponible, p.note_moyenne, p.nb_avis,
            COALESCE((SELECT json_agg(c.nom ORDER BY c.nom)
                        FROM services s JOIN categories c ON c.id = s.categorie_id
                       WHERE s.prestataire_id = p.id AND s.actif), '[]'::json) AS metiers
     FROM prestataires p
     WHERE p.id = $1::bigint`,
    [req.params.id]
  );
  if (!r.rows[0]) {
    return res.status(404).json({ erreur: "Ce profil n’existe pas." });
  }
  res.json({ ...r.rows[0], pays_nom: nomPays(r.rows[0].pays_code) });
}));

// Le site web (dossier « web ») est servi par la même application : une seule adresse pour tout
app.use(express.static(path.join(__dirname, 'web')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`API OCD démarrée sur http://localhost:${PORT}`);
});
