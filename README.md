# Surveillance GNSS low-cost d'un glissement de terrain

Chaîne de traitement complète pour un réseau de stations GNSS bas coût (u-blox ZED-F9P) qui suit les
déplacements d'un glissement lent (région du Schwarzsee, FR) :

**stations mobiles → LoRa → base → 4G → canal Telegram privé → GitHub Actions → résultats sur GitHub Pages**

Site : <https://aubin44.github.io/GNSS/> (démarche, résultats, précision, problèmes rencontrés, traitement en direct)

> ⚠️ Les données du dépôt sont **simulées** : fichiers binaires UBX-RXM-RAWX au format exact d'un ZED-F9P,
> mais au contenu synthétique, générés avec une vérité terrain connue pour valider la chaîne.

## Jeu de test

| Station | Vitesse simulée | Direction | Vitesse retrouvée (14 j) |
|---|---|---|---|
| BASE | stable | – | – |
| STM1 | 5 mm/j | 200° | 5,19 ± 0,14 mm/j |
| STM2 | 1 mm/j | 215° | 1,34 ± 0,12 mm/j |
| STM3 | 10 mm/j | 190° | 10,18 ± 0,14 mm/j |

Sessions statiques d'une heure par jour (01:00–02:00 GPST, 30 s) du 25.11 au 08.12.2026.
Erreur par session fixée par rapport à la vérité : ≈ 3 mm en horizontal, ≈ 2 cm en vertical.
Cinq problèmes sont injectés volontairement (session écourtée, masque à 35°, fichier manquant,
saut de cycle, bruit ×4) ; leur effet est décrit sur le site.

## Structure

```
sim/generate_dataset.py      simulateur des fichiers bruts (UBX + navigation RINEX + vérité)
docs/                        site GitHub Pages
  index.html, css/, img/
  js/gnss-core.js            moteur de calcul (UBX, éphémérides, SPP, doubles différences, LAMBDA)
  js/series.js               séries temporelles, vitesses, comparaison à la vérité
  js/worker.js, js/app.js    traitement en direct dans le navigateur + affichage
  vendor/chart.umd.js        Chart.js 4.4.4 (licence MIT)
  data/raw/AAAAMMJJ/*.ubx    fichiers bruts des stations
  data/nav/BRDC_*.rnx        navigation RINEX 3.04 (un fichier par jour)
  data/manifest.json         inventaire des sessions + coordonnées de la base
  data/results.json, resultats.csv   résultats publiés
  data/truth.json            vérité terrain (simulation uniquement)
scripts/process.mjs          traitement de toutes les sessions (Node.js, utilisé par Actions)
scripts/build_manifest.py    reconstruit manifest.json depuis docs/data/raw et docs/data/nav
scripts/telegram_fetch.py    lecture du canal Telegram (Telethon, compte dédié)
scripts/telegram_upload.py   publication des fichiers de test dans le canal (API Bot)
scripts/telegram_session.py  création de la session Telethon (une fois, en local)
.github/workflows/traitement.yml   toutes les 6 h + manuel + à chaque nouvelle donnée
```

## Utilisation locale

```bash
python3 sim/generate_dataset.py      # régénère le jeu de test (numpy)
python3 scripts/build_manifest.py
node scripts/process.mjs             # ≈ 10 s pour 42 sessions
python3 -m http.server -d docs 8000  # puis http://localhost:8000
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

## Brancher de vraies données

1. Créer un bot « station » (@BotFather), l'ajouter comme administrateur d'un canal privé.
2. Sur un compte Telegram **dédié** : `python3 scripts/telegram_session.py` → copier la session.
3. Secrets du dépôt (Settings › Secrets › Actions) : `TG_API_ID`, `TG_API_HASH`, `TG_SESSION`, `TG_CHANNEL`.
4. La base publie `STATION_AAAAMMJJ.ubx` et `BRDC_AAAAMMJJ.rnx` dans le canal.
5. Mettre les coordonnées ECEF de la base dans `docs/data/manifest.json`, supprimer les données simulées
   et `truth.json`.

Pour tester la chaîne Telegram avec le jeu simulé :
`TG_BOT_TOKEN=… TG_CHANNEL=… python3 scripts/telegram_upload.py --date 20261125`.

## Limites connues

- GPS uniquement (L1 C/A + L2C) ; Galileo/BeiDou à ajouter pour de vraies données.
- La navigation doit être fournie en RINEX (le décodage des trames UBX-RXM-SFRBX n'est pas encore fait).
- Pas de modèle de variation de centre de phase d'antenne (utiliser la même antenne partout).
- Résultats à recouper avec RTKLIB demo5 avant déploiement :
  ```bash
  convbin -r ubx -o STM1.obs docs/data/raw/20261125/STM1_20261125.ubx
  convbin -r ubx -o BASE.obs docs/data/raw/20261125/BASE_20261125.ubx
  rnx2rtkp -p 3 -f 2 -m 15 -o STM1.pos STM1.obs BASE.obs docs/data/nav/BRDC_20261125.rnx
  ```
- Dans un dépôt public, GitHub désactive les workflows planifiés après 60 jours sans activité.
