// API OCD - première route : prestataires proches d'une position
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');

const app = express();
app.use(cors());
app.use(express.json());

// Connexion à la base Supabase (adresse lue dans le fichier .env)
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

// Route de test : l'API fonctionne-t-elle ?
app.get('/', (req, res) => {
  res.json({ message: "API OCD en marche" });
});

// GET /prestataires?lat=3.8667&lng=11.5167&rayon_km=10&categorie=2
app.get('/prestataires', async (req, res) => {
  const lat = parseFloat(req.query.lat);
  const lng = parseFloat(req.query.lng);
  const rayonKm = parseFloat(req.query.rayon_km) || 10;
  const categorie = req.query.categorie ? parseInt(req.query.categorie, 10) : null;

  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    return res.status(400).json({ erreur: "Les paramètres lat et lng sont obligatoires." });
  }
  if (rayonKm <= 0 || rayonKm > 100) {
    return res.status(400).json({ erreur: "rayon_km doit être compris entre 1 et 100." });
  }

  try {
    const resultat = await pool.query(
      `SELECT p.id, p.nom_affiche, p.ville, p.note_moyenne, p.verifie,
              ROUND((ST_Distance(p.position,
                     ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326)::geography) / 1000)::numeric, 1)
                AS distance_km
       FROM prestataires p
       WHERE p.disponible
         AND ST_DWithin(p.position,
                        ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326)::geography,
                        $3::float8)
         AND ($4::int IS NULL OR EXISTS (
               SELECT 1 FROM services s
               WHERE s.prestataire_id = p.id AND s.actif AND s.categorie_id = $4::int))
       ORDER BY distance_km
       LIMIT 20`,
      [lng, lat, rayonKm * 1000, categorie]
    );
    res.json(resultat.rows);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ erreur: "Erreur serveur." });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`API OCD démarrée sur http://localhost:${PORT}`);
});