# Phase 3 — écritures pendant la lecture

## Point de référence

L'utilisateur écoute des morceaux de quelques minutes et ne souhaite aucune sauvegarde périodique de la progression. Le checkpoint `playback.json` du commit `b2f1e21` a donc été abandonné avant validation sur iPhone.

## Changement

Le timer de lecture garde la progression et les statistiques en mémoire sans écriture sur disque toutes les cinq secondes ni au seuil de comptabilisation d'une écoute. Les événements importants (changement de piste, pause, modification de bibliothèque, arrière-plan) continuent d'écrire l'index complet.

`index.json` reste au format précédent. L'application n'utilise plus `playback.json` ; un ancien fichier éventuel reste en place sans être lu ni supprimé. Les MP3, favoris, playlists et le moteur audio ne sont pas modifiés.

## Validation et limites

- À vérifier sur GitHub Actions : compilation Swift et IPA. Les tests TypeScript existants ne valident pas ce chemin Swift.
- À mesurer sur iPhone avant de déclarer un gain : fréquence des écritures de `index.json`, statistiques après pause, changement de titre et arrière-plan.
- Une fermeture forcée pendant la lecture peut perdre la progression et quelques secondes de statistiques depuis la dernière sauvegarde importante : c'est le comportement demandé pour éviter les écritures régulières.
- Conserver l'IPA stable et un export de bibliothèque avant installation. Si la reprise ou les statistiques régressent, revenir au commit précédent avec un nouveau build ; l'ancien index reste au format JSON compatible. Ne pas supprimer `index.json` ni les MP3.

## Checklist iPhone ciblée

- [ ] Installer la mise à jour sans perdre titres, favoris, playlists et dossiers.
- [ ] Lire un morceau puis forcer la fermeture ; confirmer qu'aucune reprise à la seconde près n'est attendue.
- [ ] Mettre en pause, changer de titre puis relancer ; vérifier le bon titre et la bonne position.
- [ ] Passer en arrière-plan, verrouiller l'écran, relancer et vérifier la reprise.
- [ ] Vérifier import, sauvegarde/restauration et lecture en mode avion.
- [ ] Examiner le journal Diagnostic si une écriture ou une reprise échoue.
