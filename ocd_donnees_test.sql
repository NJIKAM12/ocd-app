-- =====================================================
-- OCD : données de TEST (fictives) - Cameroun
-- À coller dans le SQL Editor de Supabase, après le schéma
-- =====================================================

-- Pays
INSERT INTO pays (id, code_iso, nom, indicatif) VALUES
(1, 'CM', 'Cameroun', '+237');

-- Catégories (1 = groupe parent, les autres sont des métiers)
INSERT INTO categories (id, parent_id, nom) VALUES
(1, NULL, 'Bâtiment'),
(2, 1, 'Plomberie'),
(3, 1, 'Électricité'),
(4, NULL, 'Couture');

-- Utilisateurs fictifs (1 client + 5 prestataires)
INSERT INTO utilisateurs (id, telephone, telephone_verifie, nom, pays_id, role) VALUES
(1, '+237600000001', TRUE, 'Client Test',    1, 'client'),
(2, '+237600000002', TRUE, 'Paul Mbarga',    1, 'prestataire'),
(3, '+237600000003', TRUE, 'Aïcha Njoya',    1, 'prestataire'),
(4, '+237600000004', TRUE, 'Samuel Etoga',   1, 'prestataire'),
(5, '+237600000005', TRUE, 'Grace Tchamba',  1, 'prestataire'),
(6, '+237600000006', TRUE, 'Idriss Mfoumou', 1, 'prestataire');

-- Prestataires (ST_MakePoint(longitude, latitude))
INSERT INTO prestataires
  (id, utilisateur_id, nom_affiche, description, ville, position, rayon_km, verifie, disponible, note_moyenne, nb_avis)
VALUES
(1, 2, 'Mbarga Plomberie',   'Plombier, dépannage rapide',     'Yaoundé', ST_SetSRID(ST_MakePoint(11.5170, 3.8960), 4326)::geography, 10, TRUE,  TRUE, 4.5, 12),
(2, 3, 'Aïcha Couture',      'Couture sur mesure, retouches',  'Yaoundé', ST_SetSRID(ST_MakePoint(11.5200, 3.8230), 4326)::geography, 8,  FALSE, TRUE, 4.2, 5),
(3, 4, 'Etoga Électricité',  'Installation et réparation',     'Yaoundé', ST_SetSRID(ST_MakePoint(11.4900, 3.8700), 4326)::geography, 15, TRUE,  TRUE, 4.8, 20),
(4, 5, 'Tchamba Plomberie',  'Plomberie et sanitaires',        'Douala',  ST_SetSRID(ST_MakePoint(9.7679, 4.0511), 4326)::geography,  10, TRUE,  TRUE, 4.0, 8),
(5, 6, 'Mfoumou Électricité','Électricien du bâtiment',        'Douala',  ST_SetSRID(ST_MakePoint(9.7300, 4.0600), 4326)::geography,  12, FALSE, TRUE, 3.9, 3);

-- Services proposés
INSERT INTO services (prestataire_id, categorie_id, titre, prix_min, prix_max) VALUES
(1, 2, 'Réparation de fuite',        5000,  25000),
(2, 4, 'Robe et tenue sur mesure',   10000, 60000),
(3, 3, 'Installation électrique',    15000, 100000),
(4, 2, 'Installation sanitaire',     10000, 80000),
(5, 3, 'Dépannage électrique',       5000,  30000);

-- Remet les compteurs d'identifiants à jour
SELECT setval(pg_get_serial_sequence('pays', 'id'),          (SELECT MAX(id) FROM pays));
SELECT setval(pg_get_serial_sequence('categories', 'id'),    (SELECT MAX(id) FROM categories));
SELECT setval(pg_get_serial_sequence('utilisateurs', 'id'),  (SELECT MAX(id) FROM utilisateurs));
SELECT setval(pg_get_serial_sequence('prestataires', 'id'),  (SELECT MAX(id) FROM prestataires));
