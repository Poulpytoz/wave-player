# Wave Player — phase 2 : tests et diagnostic

## Portée

Phase 1 validée sur iPhone par l'utilisateur. Branche de départ `refactor/ios-only`, commit `69dfec7`. Les données musicales, le stockage JSON et le moteur audio ne sont pas migrés pendant cette phase.

## Modifications

- Tests Node natifs du comportement réel de recherche, tri et fusion des messages complets ou différentiels du bridge. Les fonctions correspondantes ont été extraites sans changer leur logique.
- Test Swift Foundation du journal local, exécuté sur le runner macOS avant la compilation IPA.
- Journal `DiagnosticLog.swift` en cache local, limité à 256 Ko et consultable, exportable ou effaçable dans Paramètres → Diagnostic. Les entrées contiennent des catégories d'événements et des codes d'erreur, sans descriptions d'erreur ni chemins des fichiers musicaux.
- Journalisation du lancement (version et build), échec d'ouverture et de sauvegarde de la bibliothèque, import et sa durée, échec de lecture et de waveform, interruption ou changement de route audio, échec de lecture d'une sauvegarde et arrêt du processus WKWebView.
- CI : tests TypeScript et test Swift macOS avant la compilation ARM64. Les paramètres de signature et le bundle ID restent inchangés.

## Limites et validation requise

Les tests actuels ne couvrent pas encore la persistance native de la bibliothèque, la restauration complète, l'import de gros dossiers, la file aléatoire ni les interruptions audio sur iPhone. Ils ne prouvent pas la fiabilité des scénarios réels. Avant de conclure, vérifier sur GitHub Actions la compilation Swift et l'artifact, puis sur l'iPhone : mise à jour sans perte de bibliothèque, lecture en mode avion, import, sauvegarde/restauration d'un jeu de test, affichage/export/purge du journal et relance de l'application. Garder l'IPA précédente et un export de bibliothèque pour le retour arrière.

Pour revenir au code antérieur, conserver le commit `69dfec7` sur la branche et annuler uniquement le commit de phase 2 après l'avoir isolé. Ne pas supprimer les données de l'application et ne pas supposer qu'une ancienne IPA restaure des données modifiées.
