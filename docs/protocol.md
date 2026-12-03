# Protocole tado° — reconstruction à partir de la version 10.12.0

## 1. Portée et niveau de preuve

Cette documentation décrit les échanges identifiés dans **l’application web embarquée** de l’APK tado°, pas une API officiellement garantie. L’interface Electron est une implémentation indépendante. Le code Android natif et la liaison radio avec les thermostats ne sont pas reproduits : Tado° Manager communique avec le cloud tado° en HTTPS.

| Élément | Identification |
| --- | --- |
| Fichier fourni | `tado°_10.12.0_APKPure.xapk` |
| Package et version déclarés dans `manifest.json` | `com.tado`, `10.12.0`, code `1601012001` |
| SHA-256 du XAPK | `9356bb7415f459a147797bd5a800d38d71773a4dbccaa09b9474ca466e80f292` |
| APK de base | `com.tado.apk` |
| SHA-256 de l’APK de base | `65abef3439c2a1d15790aff8f6894bdf41e97201385604f8ecd9e8d8d1243717` |
| Configuration analysée | `assets/www/en/configs/prod/config.js` |
| Bundle analysé | `assets/www/en/main-SMF5CJRG.js` |

**Observé statiquement :** paramètres OAuth, construction des URLs, méthodes HTTP, transformation des consignes, distinction classique/X, récupération des maisons dans le jeton.

**Adapté ou déduit :** accès direct à `hops.tado.com` à partir du préfixe proxy `/api/hops.tado.com`, interception du callback OAuth dans une fenêtre Electron, choix de sécurité et de reprise sur erreur.

**Non validé en conditions réelles :** acceptation du client OAuth dans Electron, éventuelles restrictions de navigateur, accessibilité des services directs, schémas complets des réponses, quotas effectifs et application physique des consignes. Aucune connexion à un compte, capture de trafic ou commande réelle n’a été effectuée. Les réponses des tests sont synthétiques.

### Provenance REA

REA a ouvert et extrait le XAPK, puis l’APK de base, et analysé statiquement les deux sources JavaScript sélectionnées :

- Extraction XAPK : `ev_800f716905533a72dadb87caccd34c07674dd850abab401bd119234e23b82f23`.
- Extraction APK : `ev_a4150bf101f21831e79051e9d1397c731b06291f6c86c11519e7e3c4058de447`.
- Analyse JavaScript : `ev_defac35395fad33bcfd2835614baa649deb5f2a492950e3a453cedaf52178cf4`.
- Vue résumée : `ev_f336133cfffd7b9d11efd5be85d15eb55f23ab3622ef831c662104ab0f7d4d82`.

Le graphe est **partiel** : 512 fichiers non sélectionnés, plafond de 4 000 nœuds sémantiques par fichier, aucune exécution du bundle. Une tentative de trace de l’URL token n’a trouvé aucun nœud dans ce graphe partiel ; ce résultat n’est pas utilisé comme preuve d’absence.

Le moteur Android JADX de REA n’est pas configuré (`REA_JADX_MCP_JAR` manquant). Cela n’empêche pas l’extraction ni l’analyse JavaScript ; aucune décompilation du code natif n’est revendiquée.

Les extraits ciblés ont ensuite été relevés séparément dans le texte extrait, sans exécution, avec Python. Ces extraits du code de l’application officielle **ne sont pas versionnés** : `scripts/extract-evidence.py` les régénère en local dans `docs/evidence/source-excerpts.json` (ignoré par git), avec leurs positions, leurs sources, leurs empreintes et les références REA. Les empreintes SHA-256 du XAPK, de l’APK et des deux sources analysées sont conservées dans [`../test/fixtures/contracts.json`](../test/fixtures/contracts.json) (`provenance`) ; quand le fichier local existe, les tests vérifient qu’il correspond. Les positions sont des indices de caractères Unicode Python, pas des offsets DEX ou des adresses natives. Les identifiants REA seuls dépendent de la session ; les extraits locaux permettent la consultation durable.

Reproduction des extraits depuis le même XAPK :

```bash
python3 scripts/extract-evidence.py '/chemin/tado°_10.12.0_APKPure.xapk'
```

Le script refuse une autre empreinte : une nouvelle version exige une nouvelle analyse, pas une mise à jour automatique des attentes des tests.

## 2. Transport et séparation des services

| Service | Configuration embarquée | URL utilisée par Tado° Manager |
| --- | --- | --- |
| OAuth | `https://login.tado.com` | Même domaine |
| API classique | `/api/my.tado.com/api` et `https://my.tado.com/api` | `https://my.tado.com/api/v2` |
| API tado° X | `/api/hops.tado.com` | `https://hops.tado.com` (accès direct déduit) |

Le bundle contient aussi des endpoints GraphQL et des services utilisateurs, énergie et diagnostic. Ils ne sont pas nécessaires au périmètre chauffage implémenté et ne sont pas reproduits.

Les appels métier utilisent :

```http
Accept: application/json
Authorization: Bearer <access_token>
Content-Type: application/json
```

`Content-Type` est envoyé uniquement lorsqu’un corps JSON est présent. Les appels OAuth sont encodés en `application/x-www-form-urlencoded`, pas en JSON. Le bundle ajoute un en-tête de télémétrie `X-Amzn-Trace-Id: tado=webapp-3926` ou `webview-3926` ; Tado° Manager l’omet volontairement pour ne pas se présenter comme le client officiel. Son éventuelle nécessité côté serveur n’est pas établie.

Tado° Manager effectue les requêtes dans le processus principal Electron, pas dans le renderer. TLS reste vérifié ; les redirections des requêtes API sont refusées. Aucun proxy configurable ni URL arbitraire n’est exposé par IPC.

## 3. Authentification : deux modes, code d’appareil par défaut

Tado° Manager propose deux modes de connexion. L’utilisateur choisit sur l’écran d’accueil ; seul ce choix est mémorisé localement (`localStorage`), jamais un jeton.

### 3.1 Code d’appareil (par défaut, recommandé)

Source : **documentation publique tado°**, pas l’APK — [How do I authenticate to access the REST API?](https://help.tado.com/en/articles/8565472-how-do-i-authenticate-to-access-the-rest-api) (4 mars 2025), destinée aux « amateurs et projets open source ». Flux OAuth 2.0 Device Authorization Grant (RFC 8628).

| Paramètre | Valeur |
| --- | --- |
| `client_id` public tiers | `1bb50063-6b0c-4d11-bd99-387f4a91cc46` |
| Démarrage | `POST https://login.tado.com/oauth2/device_authorize?client_id=…&scope=offline_access` |
| Page de validation | `https://login.tado.com/oauth2/device?user_code=<code>` |
| Interrogation | `POST https://login.tado.com/oauth2/token`, `grant_type=urn:ietf:params:oauth:grant-type:device_code` |
| Renouvellement | même endpoint, `grant_type=refresh_token`, **avec le même `client_id`** |

Déroulé dans Tado° Manager :

1. Le processus principal demande un code. La réponse est validée : `device_code` non vide, `user_code` court et alphanumérique, `expires_in` positif (plafonné à 30 min), et `verification_uri_complete` qui doit être exactement la page `login.tado.com/oauth2/device` avec le même `user_code`. Sinon : `INVALID_DEVICE_RESPONSE`.
2. Le `device_code` reste en mémoire dans le processus principal ; l’interface ne reçoit que le code court, la page de validation et la durée.
3. Une fenêtre isolée (partition jetable, HTTPS seulement) s’ouvre sur la page de validation, **reconstruite à partir de l’adresse fixe** et non reprise de la réponse. L’utilisateur peut aussi valider depuis un autre navigateur ; fermer la fenêtre n’annule donc pas.
4. Interrogation toutes les `interval` secondes (5 par défaut, bornée entre 5 et 60). `authorization_pending` : on continue ; `slow_down` ou HTTP 429 : +5 s ; `access_denied` : `LOGIN_DENIED` ; `expired_token` ou délai écoulé : `LOGIN_TIMEOUT`. La déconnexion (bouton « Annuler la connexion ») arrête l’interrogation sans nouvelle requête.

Choix d’encodage : le démarrage suit la documentation tado° (paramètres dans l’URL du POST). Les échanges au token endpoint sont envoyés en `application/x-www-form-urlencoded`, comme le fait l’application officielle pour ce même endpoint, afin de ne jamais placer de jeton de renouvellement dans une URL. **Non validé sur un compte réel.**

Seuls les codes d’erreur OAuth standard (RFC 6749 §5.2, RFC 8628 §3.5) sont extraits d’un corps d’erreur, d’après une liste fermée ; le reste du corps n’est jamais lu ni transmis.

D’après la documentation tado°, le jeton de renouvellement est à usage unique (rotation) et valable 30 jours au plus. La durée du jeton d’accès est incohérente dans l’article (« 10 minutes » dans le texte, `expires_in: 3599` dans l’exemple) ; Tado° Manager se fie à `expires_in`.

### 3.2 Connexion web (déconseillée) : OAuth 2 avec PKCE

Ce mode réutilise l’identifiant de l’application web officielle de tado° et intercepte sa redirection vers `app.tado.com`. Il n’est pas prévu pour les applications tierces et peut cesser de fonctionner sans préavis. Il reste disponible uniquement par choix explicite.

Source : extraits `endpoints` et `pkce`.

| Paramètre | Valeur |
| --- | --- |
| `client_id` public | `af44f89e-ae86-4ebe-905f-6bf759cf6473` |
| Autorisation | `https://login.tado.com/oauth2/authorize` |
| Échange / renouvellement | `https://login.tado.com/oauth2/token` |
| `scope` | `home.user offline_access` |
| `response_type` | `code` |
| PKCE | `S256` |
| Callback embarqué | `https://app.tado.com/$LANG/auth/authorize` |
| Callback choisi par Tado° Manager | `https://app.tado.com/fr/auth/authorize` |

Il ne s’agit pas d’un flux `grant_type=password`. Aucun secret client embarqué n’est nécessaire dans le flux observé.

### Séquence

1. Générer un `code_verifier` aléatoire de 128 caractères autorisés, puis `code_challenge = BASE64URL(SHA256(verifier))`, sans padding.
2. Générer un `state` indépendant. Le bundle utilise le challenge d’une deuxième paire PKCE comme état ; Tado° Manager utilise directement 32 octets aléatoires encodés en base64url, avec la même fonction anti-CSRF.
3. Ouvrir la page d’autorisation dans une fenêtre Electron isolée sans Node, sans preload et avec une session éphémère.
4. Intercepter la navigation vers **l’origine et le chemin exacts** du callback avant son chargement. Vérifier `state`, l’unicité des paramètres et le délai local de cinq minutes. Le callback et le code sont à usage unique.
5. Échanger le code dans le processus principal :

```http
POST /oauth2/token
Host: login.tado.com
Content-Type: application/x-www-form-urlencoded

client_id=af44f89e-ae86-4ebe-905f-6bf759cf6473&grant_type=authorization_code&scope=home.user%20offline_access&code=<code>&code_verifier=<verifier>&redirect_uri=https%3A%2F%2Fapp.tado.com%2Ffr%2Fauth%2Fauthorize
```

L’espace peut être encodé en `+` par `URLSearchParams`, équivalent dans ce format.

Champs de réponse lus par le bundle : `access_token`, `refresh_token`, `expires_in`, `scope`, `token_type`. Tado° Manager exige un jeton Bearer non vide et une durée positive. L’expiration est calculée à partir de l’instant de réception.

### Renouvellement

```http
POST /oauth2/token
Host: login.tado.com
Content-Type: application/x-www-form-urlencoded

client_id=af44f89e-ae86-4ebe-905f-6bf759cf6473&grant_type=refresh_token&refresh_token=<refresh_token>
```

Tado° Manager anticipe l’expiration de 30 secondes et mutualise les renouvellements concurrents. Il remplace le refresh token lorsqu’une rotation est renvoyée ; conserver l’ancien si le champ est absent est un choix de robustesse, pas un comportement serveur confirmé. Un refus HTTP 400/401 pendant le renouvellement efface la session locale. Une déconnexion pendant un échange invalide son résultat, qui ne peut pas rétablir la session.

**Stockage :** jetons privés en mémoire du processus principal uniquement, jamais dans l’interface, les logs, `localStorage` ou un fichier. Il faut se reconnecter après fermeture. La déconnexion Tado° Manager est locale : elle ne révoque pas les jetons sur le serveur et ne déconnecte pas les autres clients. La configuration révèle `/oauth2/logout` et `/api/logout`, mais leur contrat n’a pas été établi et ils ne sont pas appelés.

## 4. Maisons et génération

Source : extraits `homes`, `api-base` et `generation`.

Le bundle lit la claim JWT `tado_homes`, dont chaque entrée possède un `id` :

```json
{"tado_homes": [{"id": 42}]}
```

Si le jeton ne contient pas cette claim (rien ne la garantit en mode code d’appareil), Tado° Manager lit une fois par session `GET https://my.tado.com/api/v2/me` et prend `homes[].id` (champ décrit par la spec communautaire kritsel/tado-openapispec-v2). Cela coûte une requête du quota journalier.

Cet exemple est synthétique. Le décodage local du JWT sert à la découverte ; ce n’est **pas une vérification cryptographique ni un remplacement de l’autorisation serveur**. Tado° Manager n’accepte que des identifiants entiers positifs présents dans cette liste.

Pour chaque maison :

```http
GET https://my.tado.com/api/v2/homes/42
```

Le bundle utilise `generation === "LINE_X"` pour choisir la génération X. Les autres valeurs sont traitées comme classiques, comme dans le code observé. Tado° Manager ne tente pas automatiquement un autre backend après un refus.

## 5. API classique

Source : extraits `classic`, `api-base` et `celsius`.

| Méthode | Chemin relatif à `https://my.tado.com/api/v2` | Rôle |
| --- | --- | --- |
| GET | `/homes/{homeId}` | Détails de maison |
| GET | `/homes/{homeId}/state` | Présence / état de maison, observé mais non exposé dans Tado° Manager |
| GET | `/homes/{homeId}/zones` | Pièces et types |
| GET | `/homes/{homeId}/zoneStates` | États groupés, objet `zoneStates` indexé par ID |
| GET | `/homes/{homeId}/zones/{zoneId}/state` | État individuel, observé mais non utilisé |
| GET | `/homes/{homeId}/zones/{zoneId}/capabilities` | Limites et pas des consignes |
| PUT | `/homes/{homeId}/zones/{zoneId}/overlay` | Commande manuelle |
| DELETE | `/homes/{homeId}/zones/{zoneId}/overlay` | Retour au programme |

Tado° Manager lit les capteurs `sensorDataPoints.insideTemperature.celsius`, `humidity.percentage`, la consigne `setting.temperature.celsius`, `setting.power`, `overlay` et `link.state`. Les capacités de chauffage sont lues dans `temperatures.celsius.{min,max,step}`. Ces réponses sont partiellement déduites des accès aux propriétés dans le bundle et des transformations ; elles ne constituent pas un schéma serveur exhaustif.

### Consigne de chauffage pendant une heure

```json
{
  "setting": {
    "type": "HEATING",
    "power": "ON",
    "temperature": {"celsius": 21.5}
  },
  "termination": {
    "typeSkillBasedApp": "TIMER",
    "durationInSeconds": 3600
  }
}
```

**Détail important de cette version :** les appelants embarqués utilisent `termination.typeSkillBasedApp` sur la voie classique. Il ne faut pas remplacer ce champ par `type` en se fondant sur une ancienne documentation.

Autres terminaisons : `{"typeSkillBasedApp":"MANUAL"}` jusqu’à annulation, ou `{"typeSkillBasedApp":"NEXT_TIME_BLOCK"}` jusqu’au prochain créneau. Aucun `durationInSeconds` n’est ajouté dans ces deux cas.

Extinction :

```json
{
  "setting": {"type": "HEATING", "power": "OFF"},
  "termination": {"typeSkillBasedApp": "MANUAL"}
}
```

La température est absente, pas `0`. Retour au programme : `DELETE .../overlay` sans corps.

L’application sait afficher les autres types de zones, mais leur commande reste désactivée : les conversions climatisation/eau chaude du bundle n’ont pas été reconstruites.

## 6. API tado° X / Hops

Source : extrait `line-x`.

| Méthode | Chemin relatif à `https://hops.tado.com` | Rôle |
| --- | --- | --- |
| GET | `/homes/{homeId}/rooms` | Pièces et états |
| GET | `/homes/{homeId}/rooms/{roomId}` | État individuel, observé mais non utilisé |
| POST | `/homes/{homeId}/rooms/{roomId}/manualControl` | Commande manuelle |
| POST | `/homes/{homeId}/rooms/{roomId}/resumeSchedule` | Retour au programme |

Le mapper embarqué considère ces pièces comme du chauffage, utilise `connection.state === "CONNECTED"` et fixe une échelle `min=5`, `max=30`, `step=0.1`. Il lit `setting.temperature.value`, `sensorDataPoints`, `manualControlTermination` et `heatingPower`. Tado° Manager reprend cette échelle observée, qui n’est pas issue d’un endpoint de capacités X validé.

### Consigne de chauffage pendant une heure

```json
{
  "setting": {
    "power": "ON",
    "temperature": {"value": 21.5, "precision": 0.1}
  },
  "termination": {"type": "TIMER", "durationInSeconds": 3600}
}
```

Ici, la terminaison est **`type`**, pas `typeSkillBasedApp`, et la température utilise **`value`**, pas `celsius`. Le champ `setting.type` classique n’est pas ajouté.

Autres terminaisons : `{"type":"MANUAL"}` ou `{"type":"NEXT_TIME_BLOCK"}`. Le bundle supprime explicitement la durée dans ces cas.

Extinction :

```json
{
  "setting": {"power": "OFF", "temperature": null},
  "termination": {"type": "MANUAL"}
}
```

La température vaut ici **`null`**, différence à conserver par rapport au classique. Retour au programme : `POST .../resumeSchedule` avec le corps JSON **`{}`**.

## 6 bis. Actions sur toute la maison (documentation communautaire)

Ces appels ne viennent pas de l’application 10.12.0 analysée : ils suivent la documentation communautaire
(spécification OpenAPI kritsel/tado-openapispec-v2, PyTado) et restent **à valider sur une installation réelle**.
Chacun coûte une requête et passe par une confirmation native.

| Action | Classique (`my.tado.com/api/v2`) | tado° X (`hops.tado.com`) |
|---|---|---|
| Mode absent / présent | `PUT /homes/{id}/presenceLock` `{"homePresence":"AWAY"\|"HOME"}` | idem (API classique) |
| Tout éteindre | `POST /homes/{id}/overlay` `{"overlays":[{"room":"<id>","overlay":{setting OFF, termination MANUAL}}]}` | `POST /homes/{id}/quickActions/allOff` `{}` |
| Tout sur programme | `DELETE /homes/{id}/overlay?rooms=<id>,<id>` | `POST /homes/{id}/quickActions/resumeSchedule` `{}` |
| Boost | `POST /homes/{id}/overlay`, chaque pièce à son maximum, `TIMER` 1800 s | `POST /homes/{id}/quickActions/boost` `{}` |

Seules les pièces de chauffage pilotables de la dernière lecture sont visées. L’état « absent » d’une maison
classique se lit sans requête supplémentaire dans `zoneStates` (`tadoMode`) ; pour tado° X il reste inconnu.

## 7. Erreurs, cadence et sécurité des commandes

Les règles suivantes sont des choix Tado° Manager, sauf mention contraire :

- Actualisation **manuelle** uniquement. Une actualisation classique coûte deux lectures plus une lecture des capacités par pièce de chauffage ; X utilise une lecture des pièces. Aucun quota numérique n’est présumé.
- Délai de 15 secondes pour chaque requête, corps de réponse compris, via `AbortSignal.timeout`.
- GET refusé par HTTP 401 : un renouvellement, puis une seule reprise avec le nouveau jeton.
- PUT, POST et DELETE de commande : **aucune reprise automatique**, même après 401, timeout, 429 ou erreur serveur. Une erreur de transport ne prouve pas l’absence d’application de la consigne.
- 429 : remonter un statut de quota et, si fourni sous forme numérique, `Retry-After` en secondes. Pas de boucle de réessai. Les dates HTTP de `Retry-After` ne sont pas interprétées.
- Réponses 204 ou vides : succès sans objet. JSON malformé : erreur explicite. Les corps d’erreur distants ne sont ni affichés ni journalisés.
- IDs numériques positifs, maison présente dans le jeton, pièce préalablement chargée, en ligne et contrôlable. Le processus principal vérifie les limites et le pas de température ; l’interface seule n’est pas une frontière de sécurité.
- Durées locales autorisées : 60 à 86 400 secondes. Cette borne est une restriction Tado° Manager, pas une limite prouvée du serveur. L’interface propose actuellement une heure.
- Confirmation native avant chaque commande. Après acquittement, l’utilisateur actualise pour observer l’état réel.

La fenêtre principale est locale, sandboxée, sans Node, avec isolation de contexte, CSP sans réseau renderer et bridge IPC limité à six opérations. Les IPC sont réservés au frame principal de la fenêtre attendue. La fenêtre distante de connexion n’a pas ce bridge ; ses cookies et caches sont effacés à la fermeture. Les permissions, téléchargements et nouvelles fenêtres sont refusés.

### Quota journalier

Source : documentation publique tado° — [Limitation for REST API usage](https://help.tado.com/en/articles/12165739-limitation-for-rest-api-usage). 100 requêtes par jour pour un compte standard, 20 000 avec Auto-Assist ou AI Assist. Le quota est **par compte**, tous clients confondus, quel que soit le mode de connexion.

- Chaque réponse de `my.tado.com` ou `hops.tado.com` est lue pour l’en-tête `ratelimit: "perday";r=<restant>` (et `;t=<secondes avant recharge>` une fois épuisé). Un éventuel `ratelimit-policy: "perday";q=<limite>` donne la limite. Les réponses de `login.tado.com` sont comptées à part et ne modifient jamais le quota de l’API. **Format vu uniquement dans la documentation**, pas sur une réponse réelle.
- Sans en-tête, le restant est décrémenté localement et affiché comme estimation. Les compteurs locaux (par type : connexion, pièces, historique, commandes) ne décrivent que Tado° Manager depuis le démarrage et ne sont pas persistés.
- Avant chaque action, son coût est calculé depuis la mémoire, sans requête. Coût supérieur au restant : `QUOTA_INSUFFICIENT`. Lecture qui entamerait la réserve des commandes (10 par défaut, 0 à 50) : confirmation native. Les commandes de chauffage peuvent utiliser la réserve.
- Après un HTTP 429 ou `r=0;t=…`, le transport refuse localement toute requête vers l’API jusqu’à l’heure de recharge (`Retry-After`, sinon `t`, sinon une heure).
- Économie : les capacités de chaque zone sont lues une fois par session. Une actualisation classique coûte 2 requêtes au lieu de 2 + une par zone ; les jours passés de l’historique et `/me` restent en mémoire.

## 8. Régression et évolution du protocole

```bash
npm ci
npm run test:protocol
npm run test:coverage
npm run check
npm run smoke       # session graphique requise ; aucune connexion tado°
```

Les 35 tests de protocole utilisent le vrai client et son vrai transport, avec un `fetch` simulé qui refuse toute requête non prévue. Aucun accès réseau, compte ou appareil n’est nécessaire. Les contrats de [`../test/fixtures/contracts.json`](../test/fixtures/contracts.json) ont été transcrits depuis les extraits indépendamment du client ; les réponses sont explicitement synthétiques, pas des captures.

Ils verrouillent notamment :

- URL OAuth, scope, client public, PKCE S256, encodage, callback exact, CSRF, expiration et usage unique.
- Renouvellement concurrent, rotation, rejet et course avec déconnexion.
- Maisons du JWT, génération et endpoints distincts classique/X.
- Méthodes, en-têtes et corps exacts pour chaque durée, OFF et retour au programme ; absence contre `null` contre `{}`.
- Capacités, pas, bornes, zones inconnues/hors ligne et types non pris en charge.
- Reprise bornée des lectures, non-reprise des écritures, 429, redaction des erreurs et véritable signal d’expiration d’une requête pendante.

Le test de fumée Electron vérifie séparément le démarrage réel, le preload, l’IPC, la CSP, la sandbox et le blocage des popups. La CI exécute la syntaxe, les tests hors ligne avec couverture et l’audit des dépendances.

Ces tests détectent une régression du client par rapport au **contrat statique de cette version**, pas une modification distante du serveur. Avant d’affirmer la compatibilité opérationnelle, il faut effectuer une connexion consentie puis une lecture, et seulement ensuite une commande confirmée sur une pièce choisie. Ne jamais intégrer de véritables jetons, codes d’autorisation, emails ou identifiants de logement dans les fixtures.
