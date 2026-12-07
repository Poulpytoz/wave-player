# Wave Player — audit et phase 1 (7 décembre 2026)

## Point de référence

- Branche initiale : `main`; dernier commit : `3b761ae` (`Fix settings swipe and stabilize audio preparation`). Ce commit est un repère de code, pas une preuve de stabilité sur iPhone. La branche `refactor/ios-only` a ensuite été créée par l'utilisateur.
- Avant l'intervention, modifications locales déjà présentes dans `.github/workflows/ios-ipa.yml`, `ios/LocalLibrary.swift`, `ios/LocalPlayer.swift`, `ios/WaveApp.swift`, `ios/main.tsx`, `ios/mobile.css` et `src/components/Library.tsx`. Elles ont été conservées.
- Des fichiers non suivis, dont Docker, README, données JSON, pochettes, pics, vidéos et QA, étaient aussi présents. Aucun de ces fichiers ni aucun fichier musical n'a été supprimé.
- L'environnement de l'assistant ne peut pas écrire dans `.git` (`index.lock: Permission denied`) ; les commits doivent être effectués depuis le PowerShell de l'utilisateur sur la branche créée.

## Dépendances et fonctionnalités iOS conservées

- `ios/main.tsx` importe `src/components/Library.tsx`, `src/lib/format.ts`, `src/types/music.ts`, `src/styles.css`, `ios/mobile.css`, `ios/EqualizerPanel.tsx` et `ios/ListeningStatistics.tsx`.
- `src/components/Library.tsx` dépend de React, Lucide, des types et du formatage. Son résolveur de pochette serveur a été remplacé par une identité par défaut ; iOS fournit déjà explicitement `coverSource`.
- `ios/WaveApp.swift` charge `wave://local/index.html`, filtre les navigations et assure le bridge JS/Swift. La CSP dans `ios/index.html` bloque `connect-src`. Ces protections sont conservées.
- `ios/build-ipa.sh` embarque le frontend, compile les cinq fichiers Swift explicites, prend l'icône `public/icons/icon-512.png`, conserve ARM64, iOS 16, la signature ad hoc et `WavePlayer.ipa`. `ios/Info.plist` conserve `fr.waveplayer.offline`.
- Le code iOS de lecture, import, sauvegarde/restauration, favoris, playlists, statistiques, waveforms, pochettes, recherche et navigation reste présent. Son fonctionnement sur iPhone n'a pas été vérifié dans cette intervention.

## Changements de phase 1

- Découplage de `src/components/Library.tsx` de `src/lib/api.ts` ; retrait de son texte invitant à utiliser l'ancienne API. Une autre modification de ce fichier (`track.artist` seul dans la liste) précédait l'intervention.
- Suppression de 40 fichiers **suivis par Git** exclusivement associés au serveur, à la PWA ou à leur interface : `server/**`, `src/App.tsx`, `src/main.tsx`, les anciens `src/hooks/**`, les autres `src/components/**`, les autres `src/lib/**`, `index.html`, `public/manifest.webmanifest`, `vite.config.ts` et `tsconfig.server.json`.
- Suppression des types serveur inutiles dans `src/types/music.ts` ; conservation des modèles de pistes, albums, artistes, playlists et statistiques utilisés par iOS.
- `package.json` renommé `wave-player-ios`, scripts `dev`, `build`, `typecheck` centrés sur iOS ; dépendances serveur retirées. `package-lock.json` régénéré. `tailwind.config.js` analyse désormais les fichiers iOS et la bibliothèque partagée ; `tsconfig.json` cible les sources conservées.
- Workflow : la branche de développement peut construire un artifact sans déclencher le job de publication réservé à `main`. Node 24, le bundle et la signature sont inchangés.
- Documentation ajoutée : `AGENTS.md`, `README.iOS.md`. Le `README.md` préexistant est non suivi et décrit encore l'ancien serveur ; il n'a pas été écrasé.

## Validation réellement effectuée

- Inspection statique des imports iOS et de l'entrée Swift, du manifeste, de la CSP, du script de compilation et du workflow.
- `npm install --package-lock-only --offline --ignore-scripts` : réussi ; verrou mis à jour.
- `git diff --check` : aucune erreur de whitespace ; Git affiche des avertissements de conversion LF/CRLF.
- `npm ci --offline --ignore-scripts` : échec `ENOTCACHED` sur Vite 8.3.5. `npm ci --ignore-scripts --fetch-retries=0 --fetch-timeout=15000` : échec `ENOTFOUND registry.npmjs.org`. Le premier essai a retiré `node_modules`.
- Sur le PC Windows de l'utilisateur, `npm ci` a ensuite réussi (100 paquets, zéro vulnérabilité), suivi de `npm run typecheck` et `npm run build` : réussis. Build Vite 8.3.5, 1 569 modules, CSS 51,73 kB, JS 267,33 kB. Ces deux derniers contrôles ont également été reproduits dans l'environnement de travail après installation.
- Aucun build IPA ni test sur iPhone n'a été exécuté. Aucun test automatisé n'est configuré dans le projet à ce stade.

## Risques et suite de la même phase

1. Sur `refactor/ios-only`, effectuer des commits distincts pour les modifications iOS préexistantes et pour la suppression serveur. Examiner l'index avant chaque commit et exclure les données locales non suivies.
2. Compiler l'IPA avec GitHub Actions sur cette branche et récupérer l'artifact. La réussite du build ne prouve pas le fonctionnement de l'application.
3. Conserver une IPA fonctionnelle et exporter la bibliothèque avant installation. Mettre à jour l'application existante avec SideStore ; vérifier identité, données, import, sauvegarde et lecture hors ligne sur iPhone.

## Checklist iPhone pour cette phase

- [ ] Installer la nouvelle IPA comme mise à jour de `fr.waveplayer.offline` ; vérifier que la bibliothèque antérieure est intacte.
- [ ] En mode avion et Wi-Fi coupé : relancer l'app, lire plusieurs morceaux et changer de piste.
- [ ] Importer un fichier puis un dossier local ; vérifier les pochettes, waveforms et favoris.
- [ ] Créer une sauvegarde et relancer l'app ; vérifier la persistance des dossiers, pistes et favoris.
- [ ] Vérifier les playlists, statistiques, navigation par dossiers, lecture écran verrouillé et commandes Bluetooth utilisées habituellement.

## Retour arrière

Ne pas effacer les données de l'application. Garder l'IPA antérieure et l'export de bibliothèque hors du dépôt. Si la nouvelle IPA échoue, relever l'erreur et réinstaller la version précédente via SideStore seulement après avoir vérifié que cette procédure conserve ses données ; une rétrogradation de code ne restaure pas automatiquement des données migrées. Pour le code, revenir à la branche/au commit de référence dans un autre checkout ou annuler un commit de phase 1 une fois celui-ci créé. Ne pas utiliser `git reset --hard`, `git clean -fd` ni un push forcé.
