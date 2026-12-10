# Surveillance GNSS low-cost d'un glissement de terrain

Traitement automatique des fichiers bruts ZED-F9P (base + 3 stations mobiles) :

**canal Telegram → `docs/data/brut/` → calcul des sessions nouvelles → `resultats/resultats_GNSS.xlsx` + site**

Site : <https://aubin44.github.io/gnss/> · Excel : [`resultats/resultats_GNSS.xlsx`](resultats/resultats_GNSS.xlsx)

> Les séries sont **simulées** (fichiers UBX-RXM-RAWX au format exact d'un ZED-F9P, vérité connue :
> STM1 5 mm/j, STM2 1 mm/j, STM3 10 mm/j). La lecture de **vrais** fichiers ZED-F9P est validée à part
> (`docs/data/reel/`, enregistrements de [nekosaif/mtrtk](https://github.com/nekosaif/mtrtk), licence MIT).

## Fonctionnement quotidien (`.github/workflows/traitement.yml`, 04:00 UTC = 05:00 en hiver)

1. **Réception** `scripts/telegram_fetch.py` : lit les nouveaux messages du canal (un fichier par message,
   légende `STM1 2026-12-08 …`), range chaque fichier dans `docs/data/brut/AAAAMMJJ/`, journal dans
   `docs/data/telegram_etat.json`. Sans secret Telegram, il lit le canal simulé `sim/canal_telegram/`
   (une journée de plus à chaque exécution planifiée).
2. **Inventaire** `scripts/build_manifest.py` → `docs/data/manifest.json` (base : `config/reseau.json`).
3. **Calcul incrémental** `scripts/process.mjs` : `docs/data/registre_traitement.json` garde l'empreinte
   SHA-256 de chaque session (fichiers + paramètres + moteur). Session inchangée = pas de recalcul ;
   `--force` (ou la case « Recalculer » du lancement manuel) recalcule tout.
4. **Validation sur fichiers réels** `scripts/validate_real.mjs`.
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
sim/generate_dataset.py            simulateur → sim/canal_telegram/ (fichiers + messages.json)
docs/data/brut/AAAAMMJJ/           fichiers bruts reçus (UBX + navigation RINEX)
docs/data/reel/                    vrais fichiers ZED-F9P (validation)
docs/data/registre_traitement.json sessions déjà traitées
docs/data/results.json, resultats.csv, validation_reelle.json
docs/js/gnss-core.js               moteur (UBX, SFRBX, éphémérides, SPP, doubles différences, LAMBDA)
resultats/resultats_GNSS.xlsx      export Excel
```

## Méthode de calcul (`docs/js/gnss-core.js`)

1. Décodage UBX-RXM-RAWX (somme de contrôle Fletcher), pseudo-distances, phases L1/L2, C/N0, locktime.
2. Éphémérides GPS depuis la navigation RINEX 3 (algorithme IS-GPS-200, rotation terrestre, relativité).
3. Positionnement par code (SPP) : horloge de la base, position et horloge approchées du mobile.
4. Sauts de cycle : remise à zéro du locktime ou saut de la combinaison géométrie-libre > 5 cm.
5. Doubles différences code + phase (satellite de référence le plus longtemps visible), covariances
   corrélées, pondération selon l'élévation, masque 15°, troposphère de Saastamoinen.
6. Moindres carrés statiques sur la session (position + ambiguïtés flottantes).
7. LAMBDA (portage de `lambda.c` de RTKLIB) : solution fixée si ratio ≥ 3.
8. Déplacements ENU par rapport à la moyenne des 3 premières sessions fixées ; vitesses par régression pondérée.

## Brancher la vraie base

Mettre les coordonnées ECEF de la base dans `config/reseau.json`, vider `docs/data/brut/`,
`docs/data/registre_traitement.json` et `docs/data/telegram_etat.json`, supprimer `docs/data/truth.json`.

## Limites connues

- GPS uniquement (L1 C/A + L2C) ; Galileo/BeiDou à ajouter pour de vraies données.
- Le calcul RTK lit la navigation en RINEX ; le décodage UBX-RXM-SFRBX existe (`parseUBXNav`) et sert à la validation réelle.
- Pas de modèle de variation de centre de phase d'antenne (utiliser la même antenne partout).
- Résultats à recouper avec RTKLIB demo5 avant déploiement :
  ```bash
  convbin -r ubx -o STM1.obs docs/data/brut/20261125/STM1_20261125.ubx
  convbin -r ubx -o BASE.obs docs/data/brut/20261125/BASE_20261125.ubx
  rnx2rtkp -p 3 -f 2 -m 15 -o STM1.pos STM1.obs BASE.obs docs/data/brut/20261125/BRDC_20261125.rnx
  ```
- Dans un dépôt public, GitHub désactive les workflows planifiés après 60 jours sans activité.
