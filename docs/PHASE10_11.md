Attempting to perform the InitializeDefaultDrives operation on the 'FileSystem' provider failed.
# Wave Player — phases 10 et 11

## Modules extraits

- `ios/folderNavigation.ts` construit l'arborescence des dossiers, leurs compteurs et les enfants directs.
- `ios/useSystemVolume.ts` synchronise la position du contrôle de volume iOS avec son emplacement dans WKWebView. Il masque le contrôle lorsqu'il sort de la zone visible.
- `ios/PlayerTransport.tsx` affiche les commandes communes au lecteur complet et au mini lecteur.

La logique audio et les données de bibliothèque restent dans les services Swift existants. `WaveApp.swift` garde le pont WKWebView et active le geste de retour natif uniquement sur les paramètres. `LocalPlayer.swift` distingue la pause demandée par l'utilisateur de la fin d'un morceau ou d'un saut de piste.

## Vérification sur iPhone

1. Mettre à jour l'application installée sans la désinstaller et vérifier la bibliothèque.
2. Ouvrir un titre avec et sans pochette : aucun balayage du bord gauche ne doit revenir en arrière. Le balayage vers le bas réduit le lecteur ; les balayages horizontaux changent de piste.
3. Dans Paramètres et ses sous-menus, balayer depuis le bord gauche et vérifier le retour.
4. Collection → Dossiers : vérifier les dossiers racine, puis les sous-dossiers un niveau à la fois, le bouton de retour, et « Voir les titres de ce dossier ».
5. Pendant le chargement d'une pochette et d'une waveform, faire défiler le lecteur : le curseur de volume doit rester sur sa ligne sous les commandes de lecture et contrôler le volume système.
6. Vérifier : lecture en cours → suivant/précédent → lecture ; fin du morceau → suivant → lecture ; pause manuelle → suivant/précédent → pause ; toucher un titre → lecture.
7. Tester également égaliseur, lecture en arrière-plan, Bluetooth, bibliothèque et playlists.

Les vérifications Windows portent sur `npm run typecheck`, `npm run test` et `npm run build`. La compilation Swift et les interactions tactiles exigent le runner macOS et un iPhone réel.
