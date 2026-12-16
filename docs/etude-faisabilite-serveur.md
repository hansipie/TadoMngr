# Étude de faisabilité : Tado° Manager en mode serveur

*14 décembre 2026, sur la base de la version 1.3.0 (commit `19ea1f8`).*

## Objectif

Transformer Tado° Manager, aujourd'hui une application de bureau Electron, en **serveur** qui :

1. expose une **interface web** pour piloter le chauffage depuis un navigateur ;
2. expose une **API** pour une application cliente lourde (de bureau ou mobile).

## Conclusion

**C'est faisable, et pour un risque modéré.** Le cœur métier est déjà indépendant d'Electron. L'essentiel du travail se trouve dans `electron/main.mjs`, qui mélange l'orchestration, l'état et les fenêtres. Le deuxième gros chantier est la **sécurité d'accès** : aujourd'hui, seule la fenêtre locale peut parler au processus principal. Un serveur, lui, doit authentifier ses clients.

L'effort est estimé à **3 à 5 semaines** de travail pour une personne, tests compris. Le principal bénéfice : le contrôle automatique (plages, programmes, reprise locale pendant une coupure) tournerait en continu sur une machine allumée en permanence (Raspberry Pi, NAS, serveur), et non plus seulement quand le PC est allumé.

## État actuel : ce qui est réutilisable

| Couche | Taille | Dépendance à Electron | Réutilisable tel quel |
|---|---|---|---|
| `src/` (protocole tado°, HomeKit, autopilot, failover, historique, quota…) | ~4 000 lignes, 26 modules | **Aucune** : pas d'import `electron` | Oui |
| `electron/main.mjs` | 1 205 lignes | Forte : fenêtres, IPC, dialogues, tray, notifications, `safeStorage` | Non, à découper |
| `electron/preload.cjs` | 50 lignes, 40 actions | IPC | Sert de **contrat d'API** |
| `renderer/` (interface, historique, dashboard, i18n) | ~4 500 lignes | Faible : tout passe par `window.tado[method]` (`renderer/app.js:29`) | Oui, avec une couche d'adaptation |
| `test/` | 19 fichiers | Aucune | Oui |

Points favorables :

- **Un seul point d'entrée.** Toutes les actions passent par `dispatch(action, args)` (`electron/main.mjs:654`), avec une réponse homogène `{ ok, value, quota, error }`. Les erreurs sont déjà nettoyées : jamais de corps de réponse, de jeton ni de pile d'appels renvoyés au client. C'est déjà la forme d'une API.
- **Le chiffrement est injecté.** `SessionStore` et `pairing-store` reçoivent un objet `cipher` ; ils ne savent pas que c'est `safeStorage`. Les tests utilisent d'ailleurs une doublure.
- **Les événements forment une liste fermée** (`outage`, `online`, `online-login`, `live`, `cloud-range`) : on peut les transposer directement en flux SSE.
- **Le flux de connexion tado° par défaut (device code, RFC 8628) fonctionne sans navigateur intégré** : l'utilisateur saisit un code sur login.tado.com. C'est le flux idéal pour un serveur.

## Architecture cible

```
                ┌──────────────── tadomngr-server (Node ≥ 22, sans Electron) ────────────────┐
 Navigateur ──► │ HTTP(S) : fichiers statiques renderer/ + /api/v1/*  +  /api/v1/events (SSE) │
 Client lourd ─►│        │                                                                    │
                │  Authentification (session web + jetons d'API) ─► AppService (ex-main.mjs)  │
                │                                                     │                       │
                │        src/ : client tado°, HomeKitLink, autopilot, failover, historique…   │
                └───────────────────────┬───────────────────────────────┬────────────────────┘
                                        │ HTTPS                         │ HAP sur IP + mDNS (LAN)
                                   API tado°                     Bridge V3+
```

1. **`AppService`** : extraire de `main.mjs` tout ce qui n'est pas de l'interface (état, `dispatch`, `localDispatch`, `startup`, `watch`, failover, dashboard, plages cloud) dans un module sans Electron. Les dépendances système (chemin des données, chiffrement, notifications, demandes de confirmation) lui sont injectées.
2. **Serveur HTTP** : `node:http` suffit ; Fastify si l'on veut la validation de schéma et OpenAPI. Il sert les fichiers de `renderer/` et une API REST versionnée :
   - `GET /api/v1/homes`, `GET /api/v1/homes/{id}/snapshot`, `GET …/history?date=` ;
   - `POST /api/v1/homes/{id}/rooms/{room}/command`, `POST …/actions/{kind}` ;
   - `GET|PATCH /api/v1/autopilot`, `PUT …/rooms/{room}/range` ;
   - `POST /api/v1/auth/device` et `…/device/wait`, `POST /api/v1/local/pair`, etc. ;
   - `GET /api/v1/events` en **SSE** (une seule direction suffit, ce qui évite d'ajouter WebSocket).
3. **Interface web** : le code de `renderer/` reste tel quel. Une petite couche `window.tado` traduit chaque méthode en `fetch` et `onEvent` en `EventSource`.
4. **Client lourd** : il consomme la même API. L'application Electron actuelle peut d'ailleurs le devenir : soit un client léger qui pointe vers un serveur, soit un mode « tout-en-un » qui démarre `AppService` dans le même processus, comme aujourd'hui. Cela permet de garder une seule base de code.

## Points durs

### 1. Authentification et exposition réseau (critique)

Aujourd'hui, l'IPC refuse tout appelant qui n'est pas la fenêtre principale (`electron/main.mjs:1156`). Un serveur qui commande le chauffage ne peut pas être ouvert sur le réseau sans authentification. Il faut :

- un **compte administrateur** créé au premier lancement : mot de passe haché (scrypt, disponible dans `node:crypto`), session par cookie `HttpOnly`, `Secure` et `SameSite=Strict`, protection CSRF ;
- des **jetons d'API** révocables pour le client lourd, idéalement avec une portée en lecture seule ou en commande ;
- une **écoute limitée au réseau local** par défaut ; pour un accès distant, un VPN (Tailscale, WireGuard) ou un reverse proxy TLS ;
- **TLS** : à déléguer au reverse proxy (Caddy) ou un certificat auto-signé généré au premier lancement ;
- une limite de débit sur la connexion, et des en-têtes CSP stricts (la CSP actuelle de la fenêtre peut être reprise).

### 2. Confirmations natives

Dix `dialog.showMessageBox` protègent les actions sensibles : appairage, oubli du bridge, activation de l'autopilot, des plages, de la reprise locale… Sur un serveur, personne n'est devant l'écran. La confirmation doit passer **côté client**, et le serveur doit l'exiger : réponse `409 confirmation_required` accompagnée d'un résumé et d'un jeton à usage unique, puis nouvel appel avec ce jeton. L'action `estimate` (coût en quota) existe déjà et entre dans ce schéma.

### 3. Stockage des secrets sans trousseau

`safeStorage` n'existe pas hors d'Electron, et un serveur sans session graphique n'a généralement ni GNOME Keyring ni KWallet. Options possibles, à injecter via l'objet `cipher` existant :

- **Recommandé** : AES-256-GCM (`node:crypto`) avec une clé fournie par `systemd-creds` ou un secret Docker, sinon un fichier de clé en `0600` séparé des données ;
- en option : une phrase de passe saisie au démarrage. C'est plus sûr, mais le service ne peut plus redémarrer seul, ce qui va à l'encontre du but.

La migration depuis `mytado` (`legacy-decrypt.mjs`) reste dans l'application de bureau. Le serveur ne la reprend pas, mais il faudra une **importation** de l'appairage HomeKit existant, ou à défaut un nouvel appairage.

### 4. Plusieurs clients en même temps

`main.mjs` suppose une seule interface : `busy`, une seule `reading` pour le dashboard, `generation`, une seule fenêtre de connexion. Avec plusieurs navigateurs et un client lourd :

- les **commandes doivent passer en file** par maison : l'état `busy` doit être géré dans `AppService` et non par la fenêtre ;
- les **lectures doivent être mutualisées** : deux clients qui rafraîchissent ne doivent pas consommer deux fois le quota tado°. C'est un vrai **avantage** du serveur, qui peut tenir le cache et le temps réel HomeKit pour tout le monde ;
- les réglages d'interface (thème, langue, largeur) doivent passer **côté client** (localStorage), au lieu de `ui-settings.json` et `ui-language.json`.

### 5. HomeKit et réseau

- La découverte mDNS et HAP sur IP imposent que le serveur soit **sur le même réseau local** que le bridge. En Docker, il faut `network_mode: host`, sinon la découverte échoue ; la saisie manuelle de l'IP reste possible.
- Le bridge n'accepte toujours **qu'un seul contrôleur**. Le serveur devient ce contrôleur unique, ce qui rend crédible l'idée évoquée dans la réponse au commentaire : republier les thermostats vers Apple Home (`hap-nodejs` est déjà présent dans les devDependencies). Cela devient réaliste justement parce que le serveur tourne en continu.

### 6. Connexion tado°

- Le **device code** (par défaut) fonctionne tel quel.
- Le flux web PKCE (option de secours) repose sur une `BrowserWindow` isolée qui intercepte la redirection vers `app.tado.com` (`electron/main.mjs:468-586`). Il **ne peut pas être transposé** sur un serveur et sera abandonné en mode serveur.

### 7. Ce qui disparaît ou change de forme

| Aujourd'hui | En mode serveur |
|---|---|
| Icône de la barre système, couleur d'état | Indicateur d'état dans l'interface web, `GET /api/v1/status` |
| Notifications natives (coupure, retour internet) | Événements SSE ; en option, ntfy, Web Push ou e-mail |
| Démarrage automatique XDG (`background.mjs`) | Unité systemd ou conteneur `restart: unless-stopped` |
| Fenêtre *Dashboard* et option `--dashboard` | Page `/dashboard` |
| Fenêtre *Communications* | Page web, réservée à l'administrateur (journal sensible même masqué) |

### 8. Licence

GPL-3.0 reste compatible. Point à décider : si des tiers utilisent un serveur hébergé par quelqu'un d'autre, la GPL n'oblige pas à fournir les sources modifiées, contrairement à l'**AGPL-3.0**. Pour un usage personnel sur son propre réseau, cela ne change rien.

## Découpage et estimation

| Phase | Contenu | Effort |
|---|---|---|
| 0 | Extraire `AppService` de `main.mjs` ; l'application Electron l'utilise, sans changement visible | 4 à 6 j |
| 1 | Serveur HTTP, routes REST, SSE, couche `window.tado` en `fetch` | 4 à 5 j |
| 2 | Authentification (compte, sessions, jetons d'API, CSRF), confirmations en deux temps | 4 à 5 j |
| 3 | `cipher` serveur (AES-GCM et clé systemd ou Docker), import de l'appairage | 1 à 2 j |
| 4 | File de commandes et cache de lecture partagés entre clients | 2 à 3 j |
| 5 | Empaquetage : unité systemd, image Docker multi-arch (amd64, arm64), documentation | 2 à 3 j |
| 6 | Tests d'API, de sécurité (accès non authentifié, CSRF, rejeu de confirmation) et de bout en bout sur le bridge simulé | 3 à 4 j |
| **Total** | | **≈ 20 à 28 jours** |

Une spécification OpenAPI à côté de la phase 1 (environ 1 jour) faciliterait l'écriture du client lourd.

**La phase 0 est utile même si l'on s'arrête là** : `main.mjs` devient testable, et c'est le prérequis de tout le reste.

## Risques

| Risque | Gravité | Parade |
|---|---|---|
| Serveur exposé sans authentification : n'importe qui sur le réseau commande le chauffage | Élevée | Authentification obligatoire dès la phase 1, écoute sur le LAN par défaut |
| Clé de chiffrement stockée à côté des données | Moyenne | Clé hors du dossier de données (systemd-creds ou secret Docker) |
| Quota tado° consommé par plusieurs clients | Moyenne | Cache partagé et temps réel HomeKit côté serveur |
| Régressions de l'application de bureau pendant l'extraction | Moyenne | Phase 0 menée à comportement constant, les tests existants comme filet |
| Docker sans `host` réseau : pas de découverte du bridge | Faible | Documenter ; saisie manuelle de l'IP |
| Deux bases à maintenir (bureau et serveur) | Moyenne | Un seul `AppService`, l'Electron devient un client |

## Décisions prises (14 décembre 2026)

| Question | Décision | Conséquence |
|---|---|---|
| Application de bureau | **Client léger** du serveur | Une seule logique métier, côté serveur. Le mode tout-en-un est abandonné : l'Electron n'embarque plus `AppService`, et la migration `mytado` reste sa dernière tâche locale. |
| Hébergement | **systemd et Docker (NAS/Pi)** ; add-on Home Assistant **optionnel**, plus tard si le besoin apparaît | Deux cibles à empaqueter et tester. Docker multi-arch (amd64, arm64) en réseau `host`. Phase 5 : **2 à 4 j**. L'add-on, s'il vient, réutilisera l'image Docker (≈ 1 à 2 j), à condition de respecter les précautions ci-dessous. |
| Accès distant | **LAN, plus VPN** (Tailscale, WireGuard) | Écoute sur les adresses privées par défaut, refus des requêtes venant d'adresses publiques. Pas de 2FA nécessaire en v1. |
| Utilisateurs | **Un administrateur, plus des jetons d'API** | Jetons révocables à portée `read` ou `command`. Pas de gestion de rôles multi-comptes. |
| Clients lourds | **Electron et application mobile** ; intégration Home Assistant **optionnelle**, plus tard | Une spécification **OpenAPI** devient obligatoire (+1 j). L'application mobile doit pouvoir s'appairer simplement : un QR code affiché par l'interface web, qui contient l'URL et un jeton à usage unique, échangé contre un jeton d'API (+1 à 2 j). L'application mobile elle-même est hors de ce chiffrage. L'intégration HA, si elle vient, sera un projet séparé en Python qui consommera l'API et les événements (≈ 4 à 6 j). |
| Licence | **AGPL-3.0** | Possible : tout l'historique Git a un seul auteur. Les dépendances sont compatibles (MIT, ISC, BSD, Apache-2.0 ; MPL-2.0 de `hap-controller`, compatible GPL/AGPL). À faire : remplacer `LICENSE`, le champ `license` de `package.json` et la section *License* du README. Il faudra aussi afficher dans l'interface web un lien vers les sources, exigé par l'article 13. |

Estimation révisée pour le serveur : **≈ 22 à 31 jours**, sans l'application mobile ni Home Assistant (add-on et intégration).

### Précautions pour garder Home Assistant possible

Home Assistant est reporté, mais le serveur doit pouvoir l'accueillir plus tard sans être retouché. Ces règles s'appliquent dès la phase 1 ; elles sont utiles même sans HA :

1. **API versionnée et documentée** : préfixe `/api/v1`, spécification OpenAPI tenue à jour, événements SSE stables. Une intégration HA consommera l'API comme le client mobile.
2. **Interface web utilisable derrière un préfixe d'URL** : uniquement des chemins **relatifs** dans `renderer/` (fichiers statiques, appels `fetch`, `EventSource`), aucun chemin absolu commençant par `/`. HA Ingress sert les add-ons sous `/api/hassio_ingress/<jeton>/`, et un reverse proxy peut faire de même. Prévoir un test qui sert l'interface sous un préfixe.
3. **Données et configuration réglables** : dossier de données (`TADOMNGR_DATA_DIR`), adresse et port d'écoute, et chemin de la clé de chiffrement, fixés par variables d'environnement ou fichier de configuration, jamais en dur. L'add-on impose `/data` et y dépose ses options.
4. **Jetons d'API à portée limitée** (`read` ou `command`), révocables : une intégration HA recevra son propre jeton.
