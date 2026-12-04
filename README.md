<p align="center">
  <img src="build/icon.svg" width="128" height="128" alt="">
</p>

<h1 align="center">Tado° Manager</h1>

<p align="center">
  <strong>Votre chauffage tado°, sur votre bureau.</strong><br>
  Un client indépendant pour les maisons tado° classiques et tado° X : en cloud, ou en local par HomeKit quand internet tombe.
</p>

<p align="center">
  <a href="https://github.com/hansipie/TadoMngr/actions/workflows/test.yml"><img src="https://github.com/hansipie/TadoMngr/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <a href="https://github.com/hansipie/TadoMngr/actions/workflows/release.yml"><img src="https://github.com/hansipie/TadoMngr/actions/workflows/release.yml/badge.svg" alt="Paquets"></a>
  <a href="https://github.com/hansipie/TadoMngr/releases"><img src="https://img.shields.io/badge/version-1.1.1-019f8c" alt="Version 1.1.1"></a>
  <img src="https://img.shields.io/badge/Linux%20%C2%B7%20Windows%20%C2%B7%20macOS-007d70" alt="Linux, Windows, macOS">
  <img src="https://img.shields.io/badge/Electron-45-47848f?logo=electron&logoColor=white" alt="Electron 45">
  <img src="https://img.shields.io/badge/interface-fran%C3%A7aise-2cc4ad" alt="Interface en français">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-GPL--3.0-1f6feb" alt="Licence GPL-3.0 ou ultérieure"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/app-rooms-dark.png">
    <img src="docs/screenshots/app-rooms-light.png" width="820" alt="La fenêtre principale : une carte par pièce, avec sa température, son humidité, sa consigne et la chauffe en cours">
  </picture>
</p>

## Points forts

- 🌡️ **Toutes les pièces d’un coup d’œil** : température, humidité, consigne, chauffe en cours, mode (programme, manuel, Boost, absent, éteint).
- 🎛️ **Un potentiomètre pour la consigne**, de 5 °C à OFF, et un curseur pour sa durée (prochain créneau, durée, jusqu’à nouvel ordre). Chaque commande est confirmée.
- 🏠 **Toute la maison en un clic** : absent / présent, programme, Boost de 30 minutes, tout éteindre.
- 📈 **Historique** du jour choisi : température, consigne, demande de chauffe, humidité et météo, pièce par pièce.
- 📡 **Mode local HomeKit** (bridge V3+) : temps réel sans quota, pilotage automatique, et relais du chauffage quand internet est coupé, avec réconciliation au retour.
- 📊 **Dashboard** : une fenêtre compacte de synthèse, avec la courbe des 12 dernières heures de chaque pièce.
- 🧮 **Le quota tado° sous contrôle** : requêtes restantes, coût estimé avant chaque lecture, réserve gardée pour les commandes.
- 🌙 **Mode sombre**, qui suit le système ou un choix gardé.
- 🔒 **Sécurité d’abord** : fenêtres isolées, IPC restreint, session et appairage chiffrés par le trousseau du système.

## Captures d’écran

| Régler une pièce | Historique d’une journée |
|---|---|
| <img src="docs/screenshots/app-setpoint.png" alt="Le potentiomètre de consigne et le curseur de durée sur la carte du salon"> | <img src="docs/screenshots/app-history-light.png" alt="L’historique : météo extérieure, puis température, consigne et chauffe du salon sur 24 heures"> |

| Dashboard (clair) | Dashboard (sombre) | Historique (sombre) |
|---|---|---|
| <img src="docs/screenshots/dashboard-light.png" alt="Le dashboard en thème clair, avec la courbe des 12 dernières heures de chaque pièce"> | <img src="docs/screenshots/dashboard-dark.png" alt="Le dashboard en thème sombre"> | <img src="docs/screenshots/app-history-dark.png" alt="L’historique en thème sombre"> |

<sub>Captures faites sur une maison de démonstration (`npm run screenshots`) : aucune donnée réelle.</sub>

## À propos

Client Electron indépendant pour le chauffage tado°. Tado° Manager n’est ni édité ni soutenu par tado° GmbH ; « tado° » est une marque de son propriétaire.

## Démarrer

### Télécharger une version

Chaque [release](https://github.com/hansipie/TadoMngr/releases) fournit des paquets installables, construits par GitHub Actions (`.github/workflows/release.yml`), et leurs sommes SHA-256 dans `SHA256SUMS.txt` :

| Système | Fichiers |
|---|---|
| Linux x64 | `.AppImage` (portable), `.deb` (Debian/Ubuntu), `.rpm` (Fedora/openSUSE), `.tar.gz` |
| Windows x64 | `.exe` (installateur), `.zip` (portable) |
| macOS (Intel `x64` et Apple Silicon `arm64`) | `.dmg`, `.zip` |

```bash
sha256sum -c --ignore-missing SHA256SUMS.txt
chmod +x Tado-Manager-*-linux-x86_64.AppImage && ./Tado-Manager-*-linux-x86_64.AppImage
```

Les paquets ne sont pas signés : Windows SmartScreen demande « Informations complémentaires › Exécuter quand même », et macOS bloque la première ouverture (clic droit › Ouvrir, ou `xattr -dr com.apple.quarantine "/Applications/Tado-Manager.app"`).

Publier une version : mettre à jour `version` dans `package.json`, puis pousser le tag correspondant (`git tag v1.1.0 && git push origin v1.1.0`). Le workflow peut aussi être lancé à la main (onglet Actions, ou `gh workflow run release.yml -f release_tag=v1.0.0`) : avec `release_tag`, les paquets sont ajoutés à la release de ce tag, qui doit exister et correspondre à la version de `package.json` ; sans, ils restent des artefacts du workflow.

### Depuis le dépôt

Le projet se trouve dans le dossier `TadoMngr` (anciennement `MyTado`). Les commandes ci-dessous se lancent depuis ce dossier.

Paquet Linux x64 généré par `npm run pack` :

```bash
./dist/Tado-Manager-linux-x64/Tado-Manager
```

Le démarrage automatique à l’ouverture de session (`~/.config/autostart/tadomngr.desktop`) pointe vers cet exécutable : refaire le paquet le met à jour sur place, mais supprimer `dist/` ou déplacer le dossier du projet le casse (recocher alors la case dans l’application).

Depuis les sources, avec Node.js 24 LTS recommandé :

```bash
npm ci
npm start
```

Une session graphique et les bibliothèques système requises par Electron sont nécessaires. Ne pas désactiver la sandbox pour contourner un problème de démarrage.

## Utilisation

1. Cliquer sur **Se connecter avec tado°**, puis se connecter dans la fenêtre tado° isolée.
2. Choisir la maison. La génération classique ou X est déterminée par les détails renvoyés par tado°.
3. Lire les températures et l’humidité ; les consignes sont affichées et saisies en **°C**. Le badge de chaque pièce indique son état : programme, commande manuelle (avec son heure de fin), Boost, éteinte, maison absente.
4. Cliquer sur une pièce pour la régler. Le **potentiomètre** va de 5 °C à la consigne maximale ; son dernier cran, après un petit écart, est **OFF** (5 °C est magnétique). Le curseur **Durée** choisit jusqu’à quand la consigne tient : prochain créneau du programme, une durée, ou jusqu’à nouvel ordre. **Appliquer** envoie la consigne (ou l’arrêt), **Programme** rend la main au programme. Chaque commande nécessite une confirmation native, qui nomme la maison et la pièce.
5. **Voir le programme** : le dernier quart du bouton *Programme* (icône calendrier) ouvre le programme de la pièce **en lecture seule** : une barre de 24 h par jour, colorée selon la température, avec la liste des créneaux, le jour et le créneau en cours. En cloud (maison classique), 2 requêtes, puis gardé 5 minutes sans requête ; en local, c’est la copie des programmes, sans requête. Le programme se modifie dans l’application tado°.
6. **Toute la maison** : sous les pièces, quatre boutons agissent sur toutes les pièces, avec confirmation : *Passer en mode absent* (ou *présent*), *Programme* (toutes les pièces reprennent leur programme), *Boost* (toutes les pièces au maximum pendant 30 minutes) et *OFF* (tout éteindre). Après l’action, les pièces sont relues au bout de quelques secondes.
7. **Onglet Appareils** : les appareils de chaque pièce (type, référence et numéro de série, appareil principal, en ligne ou hors ligne depuis…, pile, verrouillage enfant, firmware), sans requête supplémentaire pour une maison classique. **Faire clignoter** fait s’identifier un appareil (LED ou écran) pour le repérer, en une requête, sans confirmation. En local, l’onglet donne les numéros de série et indique s’ils sont joignables en HomeKit ; tado° X ne fournit pas cette liste.
8. Cliquer sur **Actualiser** pour vérifier l’état. Aucun polling automatique de l’API tado°, afin de limiter les appels. Avec un bridge V3+ appairé, les cartes se mettent à jour en temps réel par HomeKit (voir *Temps réel* plus bas).
9. **Thème** : le menu *Thème*, en haut à droite, choisit l’apparence : *Système* (par défaut, suit le mode clair ou sombre du système, y compris quand il change), *Clair* ou *Sombre*. Le choix est gardé d’une session à l’autre (`ui-settings.json` dans le dossier de données) et s’applique aussi aux boîtes de dialogue natives.
10. **Dashboard** : une petite fenêtre de synthèse, en lecture seule, ouverte par l’entrée *Dashboard* du menu de l’icône de notification, ou en lançant Tado° Manager avec l’option `--dashboard` (pratique pour un raccourci clavier, ou sous GNOME sans l’extension AppIndicator). Elle affiche, pour la maison lue en dernier : le mode (cloud, local, coupure d’internet), la présence, chaque pièce (température, consigne ou arrêt, humidité, chauffe en cours), les alertes (pièce hors ligne, pile faible, quota bas) et le quota restant. Sous chaque pièce, une **courbe des 12 dernières heures** : température mesurée, consigne et périodes de chauffe (bandes orangées, plus foncées quand la demande est forte). Ces courbes viennent des valeurs du bridge, que Tado° Manager enregistre au fil de l’eau, en mode local comme en mode cloud (fichiers de l’historique local, gardés 400 jours). Là où elles manquent (Tado° Manager fermé, pas de bridge, bridge injoignable), les rapports journaliers tado° comblent les trous : celui de la veille est lu une fois, celui du jour au plus une fois par heure et seulement s’il reste un trou après la dernière lecture (une requête par pièce), jamais dans la réserve du quota gardée pour les commandes. Pour le reste, elle reprend la dernière lecture des pièces et, avec un bridge appairé, les valeurs du bridge en temps réel, sans requête. *Ouvrir Tado° Manager* affiche la fenêtre principale.

### Mode local (HomeKit), sans internet

Troisième mode de connexion, affiché en deuxième dans la liste. Tado° Manager pilote directement l’**Internet Bridge V3+** sur le réseau local, par HomeKit (HAP sur IP, chiffré après appairage). Il n’utilise ni compte tado° ni quota. tado° X n’est pas pris en charge.

1. Retirer le bridge d’Apple Maison, de Home Assistant (HomeKit) ou de tout autre contrôleur HomeKit, car le bridge n’accepte qu’**un seul contrôleur**.
2. Choisir **Local (HomeKit)**, puis *Rechercher le bridge sur le réseau*. Saisir le code HomeKit imprimé sous le bridge et confirmer l’appairage. Une adresse IP locale peut aussi être saisie à la main.
3. Facultatif mais recommandé : se connecter une fois à tado° et afficher les pièces. Tado° Manager enregistre alors les noms des pièces et le thermostat principal de chacune. Sans ce relevé, chaque thermostat apparaît sous son nom HomeKit.
4. **Utiliser le mode local** : on peut lire la température, l’humidité, la consigne et le mode HomeKit, puis appliquer une consigne, éteindre ou passer en automatique (si le thermostat le propose). Chaque commande demande une confirmation native.

Les clés d’appairage et le relevé des pièces sont enregistrés **chiffrés** par le trousseau du système (`safeStorage`, dans `homekit-pairing.bin` du dossier de données de l’application, `~/.config/tadomngr`). Sans trousseau réel (GNOME Keyring, KWallet…), rien n’est enregistré. *Oublier ce bridge* retire l’appairage du bridge lui-même, puis efface le fichier.

**Reprise des données de MyTado.** L’application s’appelait MyTado (nom technique `mytado`). Au premier lancement sous le nom `tadomngr`, Tado° Manager reprend une seule fois les données de `~/.config/mytado` : appairage, session gardée, historique local, journal, réglages et période locale. Le trousseau du système range la clé de chiffrement sous le nom de l’application : un court processus lancé sous l’ancien nom déchiffre l’appairage et la session, que Tado° Manager rechiffre avec sa propre clé. L’ancien dossier est ensuite renommé `~/.config/mytado.migrated` (supprimable une fois la reprise vérifiée) et l’entrée `mytado.desktop` de démarrage automatique est remplacée par `tadomngr.desktop`. Si l’ancienne version tourne encore, Tado° Manager demande de la quitter d’abord. En cas d’échec (trousseau verrouillé, par exemple), rien n’est modifié et la reprise est retentée au lancement suivant. Le choix du mode de connexion et la réserve de quota, gardés par Chromium, reprennent leur valeur par défaut.

**Copie des programmes.** En mode cloud, pour une maison classique et une fois le bridge appairé, le bouton *Copier les programmes pour le mode local* enregistre, chiffrés avec l’appairage, le programme actif de chaque pièce de chauffage et la durée par défaut des commandes manuelles. Le coût s’affiche à côté du bouton : 3 requêtes par pièce (programme actif, créneaux de tous les jours en une requête, durée par défaut). La copie ne se fait qu’à la demande, pour ménager le quota. Chaque jour doit être couvert de 00:00 à 24:00 sans trou, sinon la pièce n’est pas copiée. Les créneaux sont lus à l’heure du fuseau de la maison (`dateTimeZone`).

En local, chaque pièce affiche le créneau en cours (« Programme : 20,5 °C jusqu’à 22:00 »). Le bouton **Programme** applique ce créneau au bridge. Le bridge V3+ ne propose pas de mode automatique en HomeKit, donc c’est une consigne manuelle : tado° la termine au créneau suivant, comme observé sur un bridge réel. Sans copie pour une pièce, le bouton n’apparaît pas.

**Pilotage local automatique.** En mode cloud, pour une maison à chauffage classique, le panneau *Paramètres* réunit toute la configuration : appairage du bridge (recherche, code HomeKit ; les noms des pièces viennent de la session ouverte), copie des programmes, passage immédiat en mode local, oubli du bridge, puis relais et règles une fois le bridge appairé. Le panneau se replie ; son titre indique qui pilote (cloud avec relais prêt, mode local, coupure). Il regroupe *En cas de coupure d’internet*, *Ouverture de session*, *Règles de pilotage* et *Activité* (le journal). En mode local, il propose :

- *Appliquer les programmes copiés automatiquement* : désactivé par défaut, avec confirmation native à l’activation. À l’activation, chaque pièce est remise sur son créneau en cours. Ensuite, une consigne est envoyée à chaque changement de créneau, comme tado°. Une commande faite à la main reste en place jusqu’au créneau suivant.
- *Absent* : plafonne les consignes du programme (16 °C par défaut, de 5 à 20 °C). Pas de géolocalisation.
- *Fenêtre ouverte* (expérimental, désactivé par défaut) : une baisse de 1,5 °C en 10 minutes pendant la chauffe coupe la pièce 15 minutes.
- *Hors-gel* : toujours actif quand le pilotage l’est. Une pièce éteinte qui descend sous 5 °C est chauffée à 7 °C.

Règles de priorité : fenêtre, puis hors-gel, puis absence, puis programme. Une écriture qui échoue n’est pas rejouée à l’aveugle : l’état est relu au passage suivant, et la consigne n’est renvoyée que si la pièce diffère encore, au plus toutes les 5 minutes. Le pilotage passe toutes les minutes, y compris fenêtre fermée (voir *Arrière-plan*).

Chaque action locale (automatique ou à la main) est notée dans le **journal**, `local-journal.jsonl`, qui servira à la réconciliation au retour d’internet. L’onglet **Historique** fonctionne aussi en local : Tado° Manager enregistre ce que rapporte le bridge (`local-history/`, un fichier par maison et par jour, gardé 400 jours). HomeKit n’indique que « chauffe ou non », sans intensité ni météo.

En local, la durée d’une consigne suit le réglage de la pièce dans tado°. La présence tado° et le quota sont indisponibles. **Relais en cas de coupure internet.** Une fois un bridge appairé, la case *Prendre le relais en local si internet est coupé* (désactivée par défaut, confirmation native) est proposée aussi en mode cloud. Tado° Manager vérifie alors chaque minute qu’il joint le serveur tado° par une simple poignée de main TLS, sans requête HTTP, donc sans consommer de quota. Après trois échecs d’affilée (environ une minute), il ouvre la session HomeKit, affiche un bandeau et applique les programmes copiés (avec absence, fenêtre ouverte et hors-gel selon les réglages). La session cloud reste en mémoire. Au premier succès, le cloud redevient la référence : le pilotage local s’arrête et Tado° Manager revient en mode cloud. Si Tado° Manager est lancé sans internet et que le relais est actif, il démarre directement en local ; au retour d’internet, il demande de se reconnecter à tado°.

**Arrière-plan.** Dès qu’un bridge est appairé, Tado° Manager affiche une icône dans la barre de notification : sa couleur indique l’état (vert : cloud, orange : local ou coupure, gris : non connecté), et son menu permet de rouvrir la fenêtre, d’ouvrir le *Dashboard* ou de quitter. Fermer la fenêtre ne fait que la masquer : la surveillance d’internet et le pilotage continuent ; seul *Quitter Tado° Manager* les arrête. Une seule instance tourne : relancer Tado° Manager réaffiche la fenêtre. La case *Lancer Tado° Manager en arrière-plan à l’ouverture de session* crée `~/.config/autostart/tadomngr.desktop` (option `--hidden`, sans fenêtre). Des notifications système signalent la coupure et le retour d’internet. Si internet revient alors qu’aucune session tado° n’est ouverte (après un redémarrage), Tado° Manager rend la main au cloud et demande de se connecter pour réconcilier. Sous GNOME, l’icône n’apparaît qu’avec l’extension *AppIndicator* ; sans elle, relancer Tado° Manager rouvre la fenêtre. Un PC en veille ne pilote rien. Si le dossier de l’application est déplacé, recochez la case de démarrage automatique.

**Temps réel.** Dès qu’un bridge est appairé, Tado° Manager s’abonne aux événements HomeKit du bridge : chaque changement de température, d’humidité, de consigne, de mode ou de chauffe est poussé par le bridge et met la carte de la pièce à jour sur place, sans requête tado° ni quota. Cela vaut en mode local et **aussi en mode cloud**, où la session HomeKit est ouverte à côté de la session tado°, pour la lecture seulement : les commandes passent toujours par tado°. En mode cloud, le badge *Commande manuelle / Programme automatique* reste celui du dernier *Actualiser*. Si le bridge refuse les événements, Tado° Manager le lit toutes les 30 s ; s’il coupe la connexion d’événements, Tado° Manager le lit en attendant de se réabonner une minute plus tard. Une lecture de contrôle a lieu toutes les 5 minutes même avec les événements. Les graphiques de l’onglet *Historique* du jour suivent aussi ces valeurs : chaque valeur reçue prolonge les courbes (température, humidité, consigne, chauffe) jusqu’à maintenant, redessinées au plus toutes les 15 s et jamais sous le pointeur ; les tableaux ouverts restent ouverts. Les jours passés ne changent pas. La pastille *Temps réel* (ou *Quasi temps réel* en lecture périodique) de la barre d’état indique l’heure de la dernière valeur reçue. Bridge injoignable en mode cloud : nouvel essai chaque minute.

**Réconciliation.** De retour sur le cloud, Tado° Manager liste, pièce par pièce, ce qui a été changé en local pendant la période (d’après le journal : dernière consigne, nombre de changements, échecs non confirmés). Pour chaque pièce : *Rendre la main au programme tado°* (commande cloud, confirmée) ou *Laisser tel quel*. Deux coupures non réconciliées s’additionnent en une seule période (`local-period.json`).

Les endpoints de programme (`schedule/activeTimetable`, `schedule/timetables/{id}/blocks`, `defaultOverlay`), d’actions sur toute la maison (`presenceLock`, `overlay` de plusieurs pièces, `quickActions` pour tado° X) et d’identification d’un appareil (`devices/{série}/identify`) sont documentés par la communauté et utilisés par PyTado. Ils ne figurent pas dans les preuves extraites du XAPK.

Avec un bridge en retard sur une commande cloud, la carte garde pendant quelques minutes l’état confirmé par tado°, au lieu de revenir un moment à l’ancien état.

La climatisation, l’eau chaude et les pièces hors ligne ou sans capacités reconnues sont en lecture seule. Les programmes se consultent mais ne se modifient pas. Pas d’installation d’appareils, de géolocalisation ni de connexion radio locale.

Par défaut, la case *Rester connecté sur cet ordinateur* est cochée : seul le jeton de rafraîchissement tado° (jamais un mot de passe, que Tado° Manager ne voit pas ; jamais le jeton d’accès) est gardé dans `tado-session.bin`, chiffré par le trousseau du système (Electron `safeStorage`, refusé sans trousseau), en mode 0600. tado° fait tourner ce jeton à chaque usage : chaque nouveau jeton remplace le précédent dans le fichier. Au lancement, Tado° Manager l’échange contre un jeton d’accès ; s’il est refusé, le fichier est effacé et une reconnexion est demandée ; sans internet, la session est gardée en mémoire (et le relais local s’applique si activé). Case décochée : les jetons restent en mémoire du processus principal et sont oubliés à la fermeture. *Se déconnecter* efface aussi la session gardée. Le renderer ne reçoit ni jeton ni mot de passe. La déconnexion est locale et ne révoque pas la session côté serveur.

## Validation et limites

- **93 tests de régression hors ligne passent**, dont des scénarios de bout en bout contre un bridge HomeKit simulé (coupure, reprise en local, application du programme, commande à la main, retour d’internet, réconciliation ; démarrage sans internet ni session ; bridge injoignable), sur les requêtes classiques/X, OAuth PKCE, refresh, erreurs et sécurité des commandes. Le mode local est couvert par un vrai appairage HomeKit contre un bridge simulé (`hap-nodejs`, sur l’interface locale) : lecture, écriture, contrôleur unique et retrait de l’appairage.
- Test de fumée réussi dans une vraie fenêtre Electron avec sandbox, preload, IPC et CSP.
- Paquet Linux x64 construit ; audit npm sans vulnérabilité connue au moment de la vérification.
- **Validé sur un vrai compte** : connexion et actions sur toute la maison (vérifiées dans l’application officielle). La lecture du programme et *Faire clignoter* restent à confirmer sur des appareils réels. Le mode local a été appairé à un vrai bridge V3+ : noms des pièces, lecture et consigne validés ; la copie des programmes ne l’est pas encore. L’accès direct à Hops et l’acceptation du flux OAuth dans Electron restent à confirmer. Ce logiciel n’est pas un client officiel garanti par tado°.

Une erreur réseau après une commande ne prouve pas qu’elle n’a pas été appliquée. Vérifier l’état avant de réessayer ; les écritures ne sont jamais renvoyées automatiquement.

## Tests

```bash
npm test                  # régression du protocole, sans réseau ni compte
npm run test:coverage     # couverture du cœur src/
npm run check             # syntaxe JavaScript
npm run smoke             # vrai Electron, session graphique requise
npm audit
npm run pack              # paquet pour la plateforme courante dans dist/
npm run dist              # paquets installables (AppImage, deb, rpm / exe / dmg) dans dist/
npm run screenshots       # captures du README (docs/screenshots/), sur une maison de démonstration
```

Les réponses des fixtures sont synthétiques. Les attentes sortantes sont transcrites depuis les extraits de l’APK, pas obtenues d’un serveur réel.

## Protocole et provenance

Voir **[docs/protocol.md](docs/protocol.md)** : authentification, endpoints, en-têtes, payloads, différences classique/X, erreurs, décisions d’implémentation et limites des preuves.

Les extraits du code de l’application officielle ne sont pas versionnés ; seules leurs empreintes le sont, dans `test/fixtures/contracts.json` (`provenance`). Pour les régénérer en local depuis le même XAPK, sans l’exécuter (fichier `docs/evidence/source-excerpts.json`, ignoré par git, puis vérifié par les tests) :

```bash
python3 scripts/extract-evidence.py '/chemin/tado°_10.12.0_APKPure.xapk'
```

Le XAPK et le bundle propriétaire complet ne sont pas redistribués dans ce dépôt. Le premier fichier fourni, nommé `uptodown-com.tado.apk`, était l’application Uptodown et n’est pas la source utilisée ici.

## Organisation

- `src/auth.mjs` : connexion par **code d’appareil** (par défaut, méthode documentée par tado° pour les applications tierces) ou connexion web PKCE (déconseillée, sur choix explicite), refresh, session en mémoire et reprise d’une session gardée.
- `src/session-store.mjs` : session tado° gardée (« Rester connecté »), chiffrée par le trousseau.
- `src/transport.mjs` : HTTPS, timeout, erreurs sans données sensibles.
- `src/quota.mjs` : quota journalier tado° (en-tête `ratelimit`), compteurs par type, réserve pour les commandes et blocage local après dépassement.
- `src/client.mjs` : contrats classiques/X, lecture et validation des commandes. Garde aussi la carte pièce → numéros de série pour le mode local.
- `src/homekit.mjs` : découverte mDNS, appairage, lecture et écriture HomeKit (bibliothèque `hap-controller`, transport IP seulement), restriction aux adresses du réseau local.
- `src/pairing-store.mjs` : appairage et carte des pièces, chiffrés par le trousseau du système.
- `src/local.mjs` : client du mode local, mêmes formes que le client cloud.
- `src/schedule.mjs` : validation des programmes copiés et calcul du créneau en cours au fuseau de la maison.
- `src/autopilot.mjs` : pilotage local automatique (programme, absence, fenêtre ouverte, hors-gel) et ses réglages.
- `src/journal.mjs` : journal des actions locales et résumé par pièce pour la réconciliation.
- `src/background.mjs` : démarrage automatique (entrée XDG autostart) et image de l’icône de notification.
- `src/failover.mjs` : qui pilote (cloud, local, personne), bascule sur coupure et retour, réconciliation.
- `src/connectivity.mjs` : surveillance d’internet (sonde TLS sans quota) et période locale à réconcilier.
- `src/local-history.mjs` : historique local, relu au format d’un rapport journalier tado°.
- `src/live.mjs` : temps réel par HomeKit (événements du bridge, lecture périodique en repli), dans les deux modes.
- `src/theme.mjs` : thème de l’interface (système, clair, sombre), gardé dans `ui-settings.json`.
- `src/dashboard.mjs` : synthèse du Dashboard, construite sans requête à partir de la dernière lecture et des valeurs du bridge ; courbes de l’historique local, dont les trous sont comblés par les rapports tado°.
- `src/migration.mjs` : reprise unique des données de l’ancien nom technique `mytado` (rechiffrement de l’appairage et de la session).
- `electron/` : fenêtres isolées et bridge IPC restreint.
- `electron/entry.mjs` : point d’entrée ; lance `electron/legacy-decrypt.mjs` (déchiffrement sous l’ancien nom, pour la reprise) ou `electron/main.mjs`.
- `renderer/` : interface française locale ; `renderer/app.js` porte les cartes des pièces, le potentiomètre, la durée, les actions sur toute la maison, l’onglet *Appareils* et la fenêtre de programme.
- `renderer/dashboard.html`, `renderer/dashboard.js` et `electron/dashboard-preload.cjs` : fenêtre du Dashboard, avec son propre canal IPC réduit à deux actions en lecture (sa synthèse, l’ouverture de la fenêtre principale).
- `renderer/history.js` : vue « Historique » (un graphique par pièce, curseur synchronisé). Elle lit `GET /api/v2/homes/{id}/zones/{zone}/dayReport?date=AAAA-MM-JJ`, endpoint public connu mais **absent des preuves extraites du XAPK** ; il est aussi utilisé pour tado° X sans validation sur un appareil réel.
- `test/` : contrats de référence et régression hors ligne.
- `scripts/screenshots/` : captures du README, prises dans un vrai Electron sur des données inventées (aucun compte, aucun réseau).
- `build/icon.svg` : icône de l’application ; `build/icon.png` (paquets) et `electron/icon.png` (fenêtres) en sont tirés.
- `.github/workflows/test.yml` : syntaxe, couverture et audit en CI.

## Licence

Tado° Manager est un logiciel libre : vous pouvez le redistribuer et le modifier selon les termes de la [GNU General Public License](LICENSE) publiée par la Free Software Foundation, version 3 ou (à votre choix) toute version ultérieure. Toute version distribuée, modifiée ou non, doit rester sous cette licence, avec son code source.

Il est distribué dans l’espoir d’être utile, mais **sans aucune garantie**, ni de qualité marchande ni d’adéquation à un usage particulier. Il pilote un chauffage : vérifiez l’état réel de votre installation avant de vous y fier. Les dépendances gardent leurs propres licences (MIT, ISC, BSD, Apache-2.0 ; MPL-2.0 pour `hap-controller`).

Copyright © 2026 hansipie
