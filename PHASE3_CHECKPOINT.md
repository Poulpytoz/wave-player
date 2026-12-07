# Phase 3 — checkpoint léger de lecture

## Point de référence

Branche `refactor/ios-only`, dernier build réussi avant ce changement : run GitHub Actions n°33, commit `5c5bed2`. L'utilisateur a reporté les essais iPhone de la phase 2. Cette intervention ne concerne que la fréquence et la taille des écritures de progression ; elle ne change pas le moteur audio.

## Changement

Le timer de lecture sauvegardait tout `index.json` environ toutes les cinq secondes. Il écrit désormais `playback.json`, contenant uniquement la position, le morceau courant, son compteur d'écoute et ses statistiques journalières. Les écritures sont sérialisées sur une file utilitaire. Les événements importants (changement de piste, pause, modification de bibliothèque, arrière-plan) continuent d'écrire l'index complet.

`index.json` reçoit un horodatage de sauvegarde facultatif. Au lancement, un checkpoint n'est appliqué que s'il est plus récent que cet index, que son identifiant et sa position dans la file correspondent au titre courant et que ses nombres sont valides. Une ancienne bibliothèque sans cet horodatage reste décodable ; une ancienne IPA ignore le nouveau fichier. Une erreur de lecture du checkpoint laisse l'index intact et est enregistrée dans le journal local.

## Validation et limites

- À vérifier sur GitHub Actions : compilation Swift et IPA. Les tests TypeScript existants ne valident pas ce chemin Swift.
- À mesurer sur iPhone avant de déclarer un gain : taille d'une bibliothèque importante, fréquence des écritures de `index.json`, reprise de position et statistiques après fermeture forcée, interruption et arrière-plan.
- Le checkpoint ne contient pas une seconde copie de la bibliothèque, des favoris ou des playlists. La dernière fenêtre de quelques secondes d'écoute peut être perdue en cas d'arrêt brutal, comme avant.
- Conserver l'IPA stable et un export de bibliothèque avant installation. Si la reprise ou les statistiques régressent, revenir au commit précédent avec un nouveau build ; l'ancien index reste au format JSON compatible. Ne pas supprimer `index.json` ni les MP3.

## Checklist iPhone ciblée

- [ ] Installer la mise à jour sans perdre titres, favoris, playlists et dossiers.
- [ ] Lire un morceau long plus de 15 secondes ; forcer la fermeture, relancer et vérifier position et statistiques.
- [ ] Mettre en pause, changer de titre puis relancer ; vérifier le bon titre et la bonne position.
- [ ] Passer en arrière-plan, verrouiller l'écran, relancer et vérifier la reprise.
- [ ] Vérifier import, sauvegarde/restauration et lecture en mode avion.
- [ ] Examiner le journal Diagnostic si une écriture ou une reprise échoue.
