# Phase 3 — regroupement des albums

Base de comparaison : commit `57b4082`, dont la compilation GitHub Actions a réussi.

La bibliothèque construit maintenant un index des albums par artiste et titre, puis filtre les albums avec un ensemble de titres visibles. La navigation et l'ordre des albums sont conservés, y compris lorsque deux artistes ont un album du même nom. Le premier album correspondant reste sélectionné comme auparavant.

Vérifications Windows : `npm run test` (10 tests réussis), `npm run typecheck`, `npm run build`, `git diff --check`. Benchmark synthétique `node tests/albumIndex.bench.mjs` : 1 000 albums et 10 000 titres, 33,8 ms avant, 5 ms après sur cette machine. Ce chiffre ne mesure pas la fluidité réelle sur iPhone.

À vérifier plus tard sur iPhone : ouvrir les vues Artistes et Albums avec une grande bibliothèque, filtrer/rechercher, ouvrir deux albums homonymes d'artistes différents et vérifier la navigation. La compilation native et l'installation restent à valider via GitHub Actions et SideStore.

Retour arrière possible en annulant le commit de cette optimisation, sans migration des données audio ni de la bibliothèque.
