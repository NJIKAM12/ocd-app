-- =====================================================
-- Module OCD (Opportunités C'est Dehors) - PostgreSQL + PostGIS
-- =====================================================

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;  -- recherche de texte tolérante aux fautes

-- ---------- Pays ----------
CREATE TABLE pays (
    id          SERIAL PRIMARY KEY,
    code_iso    CHAR(2) UNIQUE NOT NULL,      -- CM, SN, CI...
    nom         TEXT NOT NULL,
    indicatif   TEXT NOT NULL                 -- +237, +221...
);

-- ---------- Utilisateurs (partagés avec le module Vote) ----------
CREATE TABLE utilisateurs (
    id            BIGSERIAL PRIMARY KEY,
    telephone     TEXT UNIQUE NOT NULL,
    telephone_verifie BOOLEAN NOT NULL DEFAULT FALSE,
    email         TEXT UNIQUE,
    nom           TEXT NOT NULL,
    pays_id       INT REFERENCES pays(id),
    role          TEXT NOT NULL DEFAULT 'client'
                  CHECK (role IN ('client', 'prestataire', 'admin')),
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Catégories de métiers ----------
CREATE TABLE categories (
    id          SERIAL PRIMARY KEY,
    parent_id   INT REFERENCES categories(id),   -- ex: Bâtiment > Plomberie
    nom         TEXT NOT NULL,
    icone       TEXT
);

-- ---------- Profils prestataires ----------
CREATE TABLE prestataires (
    id               BIGSERIAL PRIMARY KEY,
    utilisateur_id   BIGINT UNIQUE NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
    nom_affiche      TEXT NOT NULL,              -- nom commercial
    description      TEXT,
    ville            TEXT,
    position         GEOGRAPHY(Point, 4326),     -- longitude, latitude
    rayon_km         INT NOT NULL DEFAULT 10,    -- zone où il accepte de se déplacer
    verifie          BOOLEAN NOT NULL DEFAULT FALSE,
    disponible       BOOLEAN NOT NULL DEFAULT TRUE,
    note_moyenne     NUMERIC(2,1) NOT NULL DEFAULT 0,
    nb_avis          INT NOT NULL DEFAULT 0,
    cree_le          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Index spatial : indispensable pour des recherches rapides par distance
CREATE INDEX idx_prestataires_position ON prestataires USING GIST (position);
CREATE INDEX idx_prestataires_nom_trgm ON prestataires USING GIN (nom_affiche gin_trgm_ops);

-- ---------- Services proposés ----------
CREATE TABLE services (
    id              BIGSERIAL PRIMARY KEY,
    prestataire_id  BIGINT NOT NULL REFERENCES prestataires(id) ON DELETE CASCADE,
    categorie_id    INT NOT NULL REFERENCES categories(id),
    titre           TEXT NOT NULL,
    description     TEXT,
    prix_min        NUMERIC(12,2),
    prix_max        NUMERIC(12,2),
    devise          CHAR(3) NOT NULL DEFAULT 'XAF',
    actif           BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX idx_services_categorie ON services(categorie_id) WHERE actif;

-- ---------- Photos (stockées ailleurs, on garde l'URL) ----------
CREATE TABLE photos_service (
    id          BIGSERIAL PRIMARY KEY,
    service_id  BIGINT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    url         TEXT NOT NULL
);

-- ---------- Demandes de contact ----------
CREATE TABLE demandes (
    id              BIGSERIAL PRIMARY KEY,
    client_id       BIGINT NOT NULL REFERENCES utilisateurs(id),
    prestataire_id  BIGINT NOT NULL REFERENCES prestataires(id),
    service_id      BIGINT REFERENCES services(id),
    message         TEXT,
    statut          TEXT NOT NULL DEFAULT 'envoyee'
                    CHECK (statut IN ('envoyee', 'acceptee', 'refusee', 'terminee')),
    cree_le         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Avis (seulement après une demande terminée) ----------
CREATE TABLE avis (
    id          BIGSERIAL PRIMARY KEY,
    demande_id  BIGINT UNIQUE NOT NULL REFERENCES demandes(id),  -- 1 avis par demande
    note        INT NOT NULL CHECK (note BETWEEN 1 AND 5),
    commentaire TEXT,
    cree_le     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =====================================================
-- REQUÊTE TYPE : techniciens d'une catégorie dans un rayon de 5 km,
-- triés du plus proche au plus éloigné
-- (le client envoie sa position : longitude -> $1, latitude -> $2)
-- =====================================================
-- SELECT p.id, p.nom_affiche, p.note_moyenne, p.verifie,
--        ST_Distance(p.position, ST_MakePoint($1, $2)::geography) / 1000 AS distance_km
-- FROM prestataires p
-- JOIN services s ON s.prestataire_id = p.id
-- WHERE s.categorie_id = $3
--   AND s.actif AND p.disponible
--   AND ST_DWithin(p.position, ST_MakePoint($1, $2)::geography, 5000)
-- ORDER BY distance_km
-- LIMIT 20;
