# Journal des modifications

Les changements notables de Tado° Manager sont notés ici. Le format suit [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) et la numérotation suit le [versionnage sémantique](https://semver.org/lang/fr/).

## [1.1.1] - 2026-12-04

### Corrigé

- L’icône de notification s’affiche de nouveau sous GNOME (extension AppIndicator), au lieu de trois petits points. Elle n’est plus remplacée juste après sa création ni toutes les minutes, mais seulement quand l’état change.

## [1.1.0] - 2026-12-04

### Ajouté

- Mode sombre. Le menu *Thème*, dans l’en-tête, choisit l’apparence : *Système* (par défaut, suit le mode clair ou sombre du système), *Clair* ou *Sombre*. Le choix est gardé d’une session à l’autre et s’applique aussi aux boîtes de dialogue natives. Les cartes des pièces, le potentiomètre, les graphiques de l’historique et le quota restent lisibles dans les deux thèmes ([#7](https://github.com/hansipie/TadoMngr/issues/7)).
- Dashboard : une fenêtre compacte de synthèse, ouverte depuis le menu de l’icône de notification ou avec l’option `--dashboard`. Elle montre le mode, la présence, l’état de chaque pièce (température, consigne, humidité, chauffe) avec la courbe des 12 dernières heures et les périodes de chauffe, les alertes (pièce hors ligne, pile faible, quota bas) et le quota restant. Les courbes viennent des valeurs du bridge, enregistrées au fil de l’eau ; là où elles manquent (Tado° Manager fermé, pas de bridge), les rapports tado° comblent les trous, lus avec parcimonie : une fois pour la veille, au plus une fois par heure pour le jour même, jamais dans la réserve du quota gardée pour les commandes ([#6](https://github.com/hansipie/TadoMngr/issues/6)).
- Icône de l’application : un cadran de thermostat autour d’une maison chauffée, sur les teintes de l’interface. Elle remplace l’icône par défaut d’Electron dans les paquets (Linux, Windows, macOS), le menu des applications et la barre des tâches.
- Licence : Tado° Manager est distribué sous GNU GPL version 3 ou ultérieure (fichier `LICENSE`).

### Corrigé

- L’interface ne reste plus bloquée quand la liste des maisons n’a pas pu être lue au démarrage (pas de réseau, ou machine mise en veille pendant le lancement en arrière-plan). Un bouton **Réessayer** apparaît, et la lecture est relancée d’elle-même au retour du réseau et à l’ouverture de la fenêtre. C’est aussi le cas quand une session gardée est restaurée alors que tado° est injoignable.
- Après une erreur réseau ou un délai dépassé, le message ne signale plus une commande peut-être appliquée que si une commande venait d’être envoyée (consigne, action sur toute la maison, clignotement d’un appareil). Une lecture qui échoue affiche seulement « Connexion réseau impossible. » ou « Délai dépassé : tado° n’a pas répondu. ».
- Le nom de l’application dans l’en-tête est le titre principal de la page, pour les lecteurs d’écran.

### Modifié

- Avec un bridge appairé, les valeurs du bridge sont aussi enregistrées dans l’historique local en mode cloud (et plus seulement en mode local) : c’est la source des courbes du Dashboard.
- Le bandeau d’accueil « Un intérieur à la bonne température. » est retiré de la page principale. Sa phrase de présentation est déplacée dans *À propos*.

## [1.0.0] - 2026-12-04

Première version publiée.

### Ajouté

- Connexion à tado° par code d’appareil (recommandé) ou par la page web, avec session gardée chiffrée par le trousseau du système.
- Pièces des maisons classiques et tado° X : température, humidité, état, consigne au potentiomètre (avec cran OFF) et durée au curseur, confirmation native de chaque commande.
- Actions sur toute la maison : absent ou présent, Programme, Boost et OFF.
- Programme de chaque pièce en lecture seule.
- Onglet *Appareils* avec le bouton *Faire clignoter*, et onglet *Historique*.
- Mode local par HomeKit avec un Internet Bridge V3+ : appairage, copie des programmes, pilotage automatique (absence, fenêtre ouverte, hors-gel), relais en cas de coupure d’internet et réconciliation au retour du cloud.
- Mises à jour en temps réel par le bridge, en mode local comme en mode cloud.
- Icône dans la barre de notification, fonctionnement en arrière-plan et démarrage automatique à l’ouverture de session.
- Reprise des données de l’ancienne application MyTado.
- Paquets installables pour Linux, Windows et macOS, avec leurs sommes SHA-256.

[1.1.1]: https://github.com/hansipie/TadoMngr/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/hansipie/TadoMngr/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/hansipie/TadoMngr/releases/tag/v1.0.0
