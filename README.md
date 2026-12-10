# Surveillance GNSS low-cost d'un glissement de terrain

Traitement automatique des fichiers bruts **Quectel LG290P** (base + 3 stations mobiles), GPS + Galileo bi-fréquence :

**canal Telegram → `docs/data/brut/` → calcul des sessions nouvelles → `resultats/resultats_GNSS.xlsx` + site**

Site : <https://aubin44.github.io/GNSS/> · Excel : [`resultats/resultats_GNSS.xlsx`](resultats/resultats_GNSS.xlsx)

> Les séries sont **simulées** : flux RTCM 3.3 au format réellement produit par un LG290P (MSM7), vérité
> connue (STM1 5 mm/j, STM2 1 mm/j, STM3 10 mm/j). Le décodage RTCM3 est vérifié par aller-retour
> `sim/rtcm3_writer.py` ↔ `docs/js/rtcm3.js` ; la physique du moteur (orbites, horloges, troposphère) est
> vérifiée sur de **vrais** enregistrements GNSS (`docs/data/reel/`, fichiers ZED-F9P de
> [nekosaif/mtrtk](https://github.com/nekosaif/mtrtk), licence MIT) — aucun jeu public LG290P base + mobile
> simultanés n'existe à ce jour.

## Récepteurs et format

| | |
|---|---|
| Module | Quectel LG290P (quadri-bande, GPS/GLONASS/Galileo/BeiDou/QZSS/NavIC) |
| Alimentation | 3,15–3,45 V ; 99 mA en poursuite ; 12 µA en mode Backup |
| Mise en veille | couper VCC ≥ 1 s (MOSFET côté haut DMG2305UX) en **laissant V_BCKP alimenté** : pas de commande ni de broche pour le mode Backup |
| Format brut | RTCM 3.3 — le LG290P n'a pas de message brut propriétaire |
| À configurer | `$PQTMCFGMSGRATE` : **MSM7** (1077 GPS, 1097 Galileo) et non MSM4 par défaut, éphémérides 1019/1046 + position 1005 sur la base, cadence 30 s, NMEA coupé |

La quantification du MSM7 vaut environ 0,6 mm sur le code et 0,14 mm sur la phase ; celle du MSM4 est
8 fois plus grossière sur la phase, d'où l'obligation d'utiliser le MSM7.

## Fonctionnement quotidien (`.github/workflows/traitement.yml`, 04:00 UTC = 05:00 en hiver)

1. **Réception** `scripts/telegram_fetch.py` : lit les nouveaux messages du canal (un fichier `.rtcm` par
   message, légende `STM1 2026-12-08 …`), range chaque fichier dans `docs/data/brut/AAAAMMJJ/`, journal dans
   `docs/data/telegram_etat.json`. Sans secret Telegram, il lit le canal simulé `sim/canal_telegram/`
   (une journée de plus à chaque exécution planifiée).
2. **Inventaire** `scripts/build_manifest.py` → `docs/data/manifest.json` (base : `config/reseau.json`).
   Il n'y a plus de fichier de navigation séparé : le flux de la base porte les éphémérides (1019/1046)
   et sa position (1005), comme un LG290P configuré en mode base.
3. **Calcul incrémental** `scripts/process.mjs` : `docs/data/registre_traitement.json` garde l'empreinte
   SHA-256 de chaque session (fichiers + paramètres + moteur). Session inchangée = pas de recalcul ;
   `--force` (ou la case « Recalculer » du lancement manuel) recalcule tout.
4. **Validation de la physique sur fichiers réels** `scripts/validate_real.mjs`.
5. **Export** `scripts/export_excel.py` → `resultats/resultats_GNSS.xlsx` (Synthèse, Sessions, une feuille
   par station, Validation réelle), puis commit automatique.

## Telegram

| Secret GitHub (Settings › Secrets and variables › Actions) | Rôle |
|---|---|
| `TG_CHANNEL` | identifiant numérique du canal privé (`-100…`) |
| `TG_BOT_TOKEN` | bot **émetteur** (celui de la base), admin du canal — workflow « Envoi test vers Telegram » |
| `TG_READER_TOKEN` | bot **lecteur**, admin du canal (un bot ne reçoit pas ses propres messages) |
| ou `TG_API_ID`, `TG_API_HASH`, `TG_SESSION` | lecture par un compte Telegram dédié (Telethon) à la place du bot lecteur |

Le bot lecteur utilise `getUpdates` : Telegram ne garde les messages que 24 h, d'où la lecture quotidienne
(fichiers ≤ 20 Mo). Le compte Telethon lit tout l'historique.

Essai complet : Actions › « Envoi test vers Telegram » (date 2026-12-08) puis Actions › « Traitement GNSS
quotidien » › Run workflow.

## Structure

```
config/reseau.json                 coordonnées de la base, stations
sim/generate_dataset.py            simulateur → sim/canal_telegram/ (fichiers .rtcm + messages.json)
sim/rtcm3_writer.py                écriture RTCM3 (MSM7, 1019, 1046, 1005)
docs/js/rtcm3.js                   décodage RTCM3 : trames CRC-24Q, MSM4-7, éphémérides, position
docs/data/brut/AAAAMMJJ/           fichiers bruts reçus (.rtcm)
docs/data/reel/                    vrais fichiers ZED-F9P (validation de la physique)
docs/data/registre_traitement.json sessions déjà traitées
docs/data/results.json, resultats.csv, validation_reelle.json
docs/js/gnss-core.js               moteur (éphémérides, SPP, doubles différences multi-GNSS, LAMBDA)
resultats/resultats_GNSS.xlsx      export Excel
```

## Méthode de calcul (`docs/js/gnss-core.js`)

1. Décodage RTCM3 : trames `0xD3`, contrôle CRC-24Q, messages MSM4 à MSM7 (pseudo-distance, phase,
   C/N0, verrouillage) pour GPS et Galileo ; éphémérides 1019 et 1046 ; position de station 1005.
2. Orbites et horloges satellites (IS-GPS-200 et ICD Galileo : constantes gravitationnelles et terme
   relativiste propres à chaque système), rotation terrestre pendant la propagation.
3. Positionnement par code (SPP) : horloge de la base, position et horloge approchées du mobile.
4. Sauts de cycle : remise à zéro du compteur de verrouillage, ou saut de la combinaison
   géométrie-libre entre les deux bandes au-delà de 5 cm.
5. Doubles différences code + phase, **un satellite de référence par constellation** — les biais
   inter-systèmes ne s'éliminent qu'à l'intérieur d'un même système. Covariances corrélées,
   pondération selon l'élévation, masque 15°, troposphère de Saastamoinen.
6. Moindres carrés statiques sur la session (position + ambiguïtés flottantes).
7. LAMBDA (portage de `lambda.c` de RTKLIB) : solution fixée si le ratio ≥ 3.
8. Déplacements ENU par rapport à la moyenne des 3 premières sessions fixées ; vitesses par
   régression pondérée.

Bandes utilisées : GPS L1 + L2, Galileo E1 + E5a (`BANDES` dans `gnss-core.js`).

## Brancher la vraie base

Mettre les coordonnées ECEF de la base dans `config/reseau.json`, vider `docs/data/brut/`,
`docs/data/registre_traitement.json` et `docs/data/telegram_etat.json`, supprimer `docs/data/truth.json`.

## Limites connues

- GPS et Galileo ; GLONASS (biais inter-fréquences) et BeiDou restent à ajouter.
- Le décodage des éphémérides Galileo (1046) n'a été vérifié que par aller-retour : à confirmer sur un
  vrai fichier LG290P.
- Le lecteur UBX (`parseUBX`, `parseUBXNav`) est conservé uniquement pour la validation sur fichiers ZED-F9P.
- Pas de modèle de variation de centre de phase d'antenne (utiliser la même antenne partout).
- Résultats à recouper avec RTKLIB demo5 avant déploiement :
  ```bash
  convbin -r rtcm3 -o STM1.obs docs/data/brut/20261125/STM1_20261125.rtcm
  convbin -r rtcm3 -o BASE.obs -n BASE.nav docs/data/brut/20261125/BASE_20261125.rtcm
  rnx2rtkp -p 3 -f 2 -m 15 -o STM1.pos STM1.obs BASE.obs BASE.nav
  ```
- Dans un dépôt public, GitHub désactive les workflows planifiés après 60 jours sans activité.
