# Phase 3 — grandes listes de titres

## Point de référence

Branche `refactor/ios-only`, dernier build IPA réussi avant ce changement : run n°35, commit `4388aad`. L'essai sur iPhone de la phase 2 est reporté par l'utilisateur. Aucun changement de stockage ou de moteur audio dans cette intervention.

## Changement

Au-delà de 200 titres, `Library.tsx` monte uniquement les lignes proches de la zone visible (avec une marge de huit lignes). La hauteur de la liste conserve l'espace de tous les titres. Le défilement de la page principale et celui de la recherche sont observés séparément. La navigation vers le titre courant calcule sa position même quand sa ligne n'est pas encore montée.

Le filtrage, le tri, la sélection de tous les titres, les favoris et la file de lecture continuent à utiliser la liste **complète** en mémoire. Seul le rendu DOM est limité. Les lignes visibles conservent leurs boutons, gestes et numéros d'ordre. Le seuil de 200 laisse le comportement précédent aux petites listes.

## Validation

- Tests TypeScript : 8 réussis, dont bornes et taille de la fenêtre pour 10 000 titres.
- TypeScript iOS et build Vite : réussis sous Windows.
- Compilation IPA et comportement sur iPhone : à vérifier. Le succès du build ne prouvera pas la fluidité ni l'absence de régression tactile.

## Checklist iPhone

- [ ] Parcourir une liste de plus de 200 titres, puis un dossier de 1 500 titres ; vérifier l'absence de trous et de sauts visibles.
- [ ] Toucher un titre au milieu et à la fin de la liste ; vérifier lecture immédiate et file d'attente complète.
- [ ] Tester favoris, sélection multiple et Tout sélectionner au-delà des lignes visibles.
- [ ] Inverser le tri, naviguer entre dossiers, rechercher et ouvrir une playlist volumineuse.
- [ ] Ouvrir puis réduire le lecteur ; utiliser « titre en cours » et vérifier que la liste le révèle.
- [ ] Vérifier que la position de défilement reste cohérente en revenant d'un autre écran.
- [ ] Vérifier le mini-lecteur et les gestes sur les lignes.

Conserver l'IPA stable et un export de bibliothèque avant installation. Si le défilement ou les actions régressent, revenir au commit `4388aad` avec une IPA de test, sans supprimer les données de l'application.
