# Phase 4 — imports et scan incrémental

## Comportement

- L'import ordinaire ne lit plus chaque fichier entier pour son SHA-256. La restauration d'une ancienne sauvegarde conserve la comparaison d'empreintes lorsque son entrée en contient une.
- L'import est traité par lots de 100 avec progression, erreurs et annulation. Les lots déjà validés restent dans `index.json`. Un lot interrompu avant validation sera repris après relance.
- Une session locale `import-session.json` conserve les références aux sources. Après fermeture forcée, « Reprendre l'import interrompu » réénumère les sources et ignore uniquement les fichiers déjà validés par cette session avec le même chemin, la même taille et la même date de modification. « Abandonner cette session » ne retire aucun titre ni MP3.
- « Actualiser les dossiers enregistrés » détecte les nouveaux fichiers et les changements de taille ou de date. Les fichiers modifiés sont revérifiés sans remplacer les titres, artistes ou pochettes personnalisés. Leur waveform est invalidée après l'enregistrement de l'index. Un titre absent reste dans la bibliothèque avec ses favoris et statistiques et apparaît comme indisponible. Un déplacement dans le même dossier enregistré conserve l'identifiant si le volume et le fichier fournissent une identité stable et unique.

## Limites

- Un déplacement ne peut être associé automatiquement à l'ancien identifiant si la source ne fournit pas d'identité de fichier fiable, notamment pour les titres importés avant l'enregistrement de cette identité ou certains fournisseurs de fichiers. Le nouveau chemin peut être indexé comme un nouveau titre et l'ancienne référence signalée indisponible. Aucun rapprochement global par empreinte n'est effectué.
- La progression « détectés » est cumulative pendant l'énumération ; elle ne prétend pas connaître à l'avance le total d'un dossier.
- L'import en arrière-plan est soumis aux limites d'iOS. Une session dont le bookmark est perdu doit être abandonnée avant de sélectionner à nouveau le dossier ; les titres déjà validés restent présents.
- Si un fournisseur de fichiers refuse d'enregistrer son bookmark, l'import reste possible mais la reprise de cette session après fermeture n'est pas garantie ; le journal local conserve l'erreur.
- Le scan conserve volontairement les tags manuels. La commande distincte « Relire les tags de la collection » demande confirmation avant de les remplacer.

## Vérification sur iPhone

Conserver une IPA fonctionnelle et exporter la bibliothèque avant la mise à jour. Installer l'IPA de test par-dessus l'application existante.

1. En mode avion, importer un dossier de 200 puis de 1 500 titres ; vérifier la progression, la lecture et les favoris préexistants.
2. Pendant un import, annuler puis reprendre. Refaire le test en fermant l'application de force après plusieurs lots validés ; vérifier le nombre de titres et l'absence de réimport des titres de la session.
3. Ajouter un fichier dans un dossier enregistré puis actualiser : un seul nouveau titre doit apparaître. Actualiser une seconde fois : aucun autre titre ne doit être ajouté.
4. Modifier un fichier puis actualiser : vérifier sa taille, sa durée, la régénération de sa waveform et la conservation d'un titre ou artiste modifié manuellement.
5. Rendre un fichier temporairement inaccessible, actualiser, puis le remettre et actualiser : ses favoris, playlists et statistiques doivent rester associés au même identifiant.
6. Déplacer un fichier récemment importé dans un sous-dossier du même dossier enregistré, actualiser et vérifier son identifiant, ses favoris, sa lecture et l'absence de doublon. Tester séparément un ancien titre sans identité de fichier.
7. Tester un MP3 corrompu et un dossier indisponible ; vérifier l'erreur et l'intégrité de la bibliothèque, puis tester une sauvegarde et une restauration ancienne.

Le build macOS vérifie la compilation Swift et la production de l'IPA. Il ne valide pas ces scénarios sur un appareil. Pour revenir au code précédent, annuler les commits de phase 4 sur la branche et produire une nouvelle IPA sans supprimer les fichiers audio, `index.json` ou l'export de bibliothèque.
