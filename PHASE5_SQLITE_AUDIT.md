# Phase 5 — audit de la migration SQLite (8 décembre 2026)

## État de référence

- Branche actuelle : `refactor/ios-only`; dernier commit observé : `6704a19`.
- Les modifications locales de la phase 4 touchent `ios/LocalLibrary.swift`, `ios/LocalPlayer.swift`, `ios/WaveApp.swift`, `ios/main.tsx`, `src/components/Library.tsx` et `src/types/music.ts`. Elles ne doivent pas être incorporées par inadvertance à un commit de migration.
- `LocalLibrary.load()` décode `Application Support/Wave/index.json`; `save()` réencode tout `LocalIndex` en écriture atomique. Une erreur de décodage remonte, sauf absence du fichier.
- `LocalPlayer.init()` charge l'index puis appelle `cleanUnindexedMedia(state)`. Le garde contre une migration partielle doit précéder tout basculement de lecture.
- Les références audio et les bookmarks sont liés à l'état actuel et aux fichiers locaux. Les MP3, pochettes et waveforms doivent rester hors de la base.
- `ios/build-ipa.sh` compile explicitement les fichiers Swift pour iOS 16 arm64. Tout nouveau fichier Swift devra être ajouté à cette commande et la liaison SQLite vérifiée sur le runner macOS.

## Modèle à migrer sans perte

`LocalIndex` contient titres et identifiants, favoris et dates, playlists et ordre, file et position, statistiques globales et quotidiennes, historique de recherche, dislikes, préférences, égaliseur, signets, dossiers importés, état aléatoire et répétition. Les nouveaux champs de session d'import de la phase 4 doivent également être couverts. Les références audio sérialisées à part et les fichiers externes ne doivent pas être confondus avec l'index.

## Séquence sûre pour la phase 5

1. Stabiliser et committer séparément les changements de phase 4, puis exporter une bibliothèque et conserver l'IPA stable.
2. Introduire un dépôt SQLite versionné, avec tables relationnelles et contraintes d'intégrité, transaction unique pour l'import initial et migrations de schéma testées. Conserver `index.json` et les bookmarks inchangés.
3. Créer une copie de sécurité vérifiée de l'index avant migration. Si JSON absent, distinguer une première installation d'un fichier manquant après migration.
4. Importer toutes les données avec leurs identifiants et leur ordre, vérifier les comptes, les relations, `PRAGMA integrity_check` et les références aux fichiers sans ouvrir ni modifier les MP3.
5. Activer la lecture SQLite uniquement après validation complète ; en cas d'échec, rester sur JSON et ne pas lancer le nettoyage des médias non indexés.
6. Prévoir un retour arrière qui exporte aussi les changements postérieurs à la migration vers un format lisible par l'ancienne IPA, ou conserver un double écrit contrôlé jusqu'à validation. Revenir simplement à l'ancienne IPA ferait perdre ces changements.

## Décisions et risques ouverts

- Choisir la granularité des écritures sans changer le moteur audio. Une table contenant seulement un instantané JSON ne satisfait pas le besoin de requêtes et d'écritures ciblées.
- Les tables doivent représenter titres, dossiers, références, favoris, playlists et membres ordonnés, historique et statistiques, signets, métadonnées, paramètres, égaliseur, état de lecture, file et imports. Indexer identifiants et clés de recherche utiles ; mesurer les tris avant d'ajouter davantage d'index.
- Tester une base de 100, 500, 1 500, 5 000 et 10 000 titres avec jeux synthétiques, reprise après interruption, corruption, disque plein, idempotence et restauration de l'ancienne bibliothèque.
- WAL doit être évalué avec la protection des fichiers et la sauvegarde des fichiers annexes `-wal`/`-shm` ; une copie naïve du seul `.sqlite` serait incomplète.
- Les tests Windows TypeScript ne valident ni la compilation Swift, ni la migration réelle, ni la mise à jour SideStore. La vérification macOS GitHub Actions et les essais sur iPhone restent indispensables.

## Checklist iPhone avant bascule

- Mettre à jour l'application existante, ouvrir la bibliothèque, contrôler favoris, playlists et ordre, statistiques, signets, historique, file et position.
- Lire en mode avion des titres du dossier WaveMP3 et des dossiers référencés, puis redémarrer l'application.
- Vérifier pochettes, waveforms, import interrompu et reprise, sauvegarde/restauration, absence de duplication ou suppression des MP3.
- Vérifier le retour à l'IPA stable avec une bibliothèque exportée après migration.

## Retour arrière Git

Créer un commit dédié à la migration seulement après stabilisation de la phase 4. Pour revenir au commit stable, créer une branche depuis `6704a19` ou utiliser `git revert <commit-de-migration>` sur la branche dédiée ; ne pas réinitialiser ni nettoyer le travail local. Le retour arrière des données exige une sauvegarde compatible réalisée après les nouvelles modifications de bibliothèque.
