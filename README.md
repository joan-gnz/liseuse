# Liseuse

Lecteur PDF pour relire le cours de maths : le poly du prof, les démonstrations et corrections d'exercices faites en classe (rédigées chaque soir par un agent d'après les notes des secrétaires et affichées sous leur énoncé), tes post-it, et un agent Claude qui répond aux questions sur le cours ouvert.

## Installer

| Ordinateur | Fichier à télécharger |
|---|---|
| Windows | `Liseuse-Setup-x.y.z.exe`, sur la [page de la dernière version](https://github.com/joan-gnz/liseuse/releases/latest) |
| Mac avec une puce Apple (M1 et suivantes) | [Liseuse-mac-arm64.dmg](https://github.com/joan-gnz/liseuse/releases/latest/download/Liseuse-mac-arm64.dmg) |
| Mac avec un processeur Intel | [Liseuse-mac-x64.dmg](https://github.com/joan-gnz/liseuse/releases/latest/download/Liseuse-mac-x64.dmg) |
| Chromebook, processeur Intel ou AMD | [Liseuse-chromebook-amd64.deb](https://github.com/joan-gnz/liseuse/releases/latest/download/Liseuse-chromebook-amd64.deb) |
| Chromebook, processeur ARM (MediaTek, Snapdragon…) | [Liseuse-chromebook-arm64.deb](https://github.com/joan-gnz/liseuse/releases/latest/download/Liseuse-chromebook-arm64.deb) |

**Mac** (menu Pomme > « À propos de ce Mac » donne la puce)

1. Ouvre le `.dmg` et glisse Liseuse dans le dossier Applications.
2. Ouvre Liseuse. macOS la bloque, parce qu'elle n'est pas signée par un compte développeur Apple payant : ferme ce message.
3. Dans Réglages Système > Confidentialité et sécurité, en bas, clique « Ouvrir quand même ». C'est à faire une fois par version installée.

Les raccourcis marchent avec Cmd comme avec Ctrl.

**Chromebook** (il faut un Chromebook qui accepte Linux ; un établissement peut l'avoir bloqué)

1. Active Linux : Paramètres > À propos de ChromeOS > Environnement de développement Linux > Configurer.
2. Dans l'application Fichiers, double-clique sur le `.deb`, puis « Installer ». Liseuse apparaît ensuite dans le lanceur, avec les applications Linux. Si l'installation est refusée, c'est sans doute l'autre fichier : essaie-le.
3. Pour lire tes PDF : clic droit sur leur dossier dans Fichiers, « Partager avec Linux ». La Liseuse les trouve alors dans `/mnt/chromeos/MyFiles`.

Le Linux du Chromebook n'a pas de trousseau : le mot de passe Cahier de Prépa y est enregistré sans vrai chiffrement.

**Mises à jour** : automatiques sous Windows seulement. Sur Mac et Chromebook, télécharge le nouveau fichier et réinstalle par-dessus ; tes post-it sont gardés. Les démonstrations, elles, arrivent toutes seules partout.

## Lancer depuis les sources

```
npm install      # une fois par PC
npm start
```

Ou double-clic sur `Liseuse.cmd`. Pour ouvrir un PDF précis : `npm start -- "chemin\cours.pdf"`.

Pour ouvrir les PDF avec la Liseuse depuis l'Explorateur : lancer une fois `register-pdf.ps1` (sans droits administrateur), puis clic droit sur un PDF, « Ouvrir avec », « Choisir une autre application », « Liseuse », « Toujours ». Windows interdit aux scripts de choisir l'application par défaut. Un PDF ouvert alors que la Liseuse tourne déjà s'ouvre dans la même fenêtre.

L'agent passe par Claude Code déjà installé et connecté sur le PC (`claude`, abonnement Claude). Aucune clé API n'est nécessaire.

## L'écran

- **Barre du haut**, de gauche à droite : panneau de gauche, retour / avant, le fichier ouvert avec le chapitre en cours de lecture en dessous, l'état de Cahier de Prépa (s'il y a quelque chose à dire), le champ **Rechercher, aller à…** (Ctrl+K), la page (clic pour taper un numéro, ou Ctrl+G), le zoom (clic sur le pourcentage : pleine largeur), chercher dans le PDF, page sombre, toutes les commandes (…), post-it, Claude. Un fin trait orange sous la barre montre où tu en es dans le PDF.
- **Panneau de gauche**, quatre onglets (Ctrl+1 à Ctrl+4) : **Fichiers**, **Sommaire**, **Ajouts**, **Post-it**. Rappuyer sur le raccourci de l'onglet ouvert ferme le panneau.
- **Panneau Claude** à droite (Ctrl+J), élargissable en tirant son bord gauche (la largeur est retenue).
- **?** ou F1 : la liste de tous les raccourcis.

## Recherche rapide (Ctrl+K)

Un seul champ pour tout atteindre en quelques touches. Tape quelques lettres (sans te soucier des accents) : la liste montre les **ajouts de l'agent** (« lagrange » → Démonstration 8 — Théorème de Lagrange), les **éléments du cours** (définitions, propositions, théorèmes, exercices…), les titres du **sommaire**, tes **post-it**, tes **discussions**, les **fichiers** du dossier et les **commandes**. Les éléments du cours et les ajouts du chapitre en cours de lecture viennent en premier. Entrée ouvre la ligne choisie (↑ ↓ pour choisir). Un nombre (« 147 », « p 147 ») va à cette page. `>` au début, ou Ctrl+Maj+P, ou le bouton « … », ne montre que les commandes (par exemple « thème » pour passer en thème clair ou sombre, « explorateur » pour afficher le PDF dans l'Explorateur, « cahier » pour relancer la mise à jour). Sans rien taper : les fichiers récents, les ajouts du chapitre en cours et les commandes principales.

## Démonstrations et corrections rédigées (« Ajouts »)

Un agent (projet cours-complet, sur Arakis) rédige chaque soir les démonstrations et les corrections d'exercices faites en classe, d'après les photos des notes des secrétaires sur le Drive, et dépose `data/demos/<nom du PDF>.json` dans le dossier OneDrive de la Liseuse. Une démonstration est repérée par le numéro du chapitre et l'étiquette (« 12/Démonstration 8 »), les numéros repartant de 1 à chaque chapitre.

- **Dans le PDF** : sous chaque énoncé qui a une démonstration ou une correction rédigée, un petit onglet terracotta, de la couleur du bouton Claude, pend du bord bas de son cadre, à droite : « Démonstration ▾ » ou « Correction ▾ » (avec un point si elle est nouvelle). L'étiquette jaune « Démonstration N » de la marge reste telle qu'imprimée et se soulève sous la souris ; le titre d'un exercice corrigé se surligne. Un clic sur l'un ou l'autre déplie la carte juste sous l'énoncé, aussi large que son cadre, sans le cacher. La carte reprend l'allure du poly : sa police (Computer Modern), ses cadres arrondis à ombre douce, dans une teinte claire du terracotta de l'application, qui marque ce que Claude a rédigé. En haut : le numéro et le titre (formules comprises), les onglets **Démonstration** (ou Correction) / **Plan** (ou la touche P, ou un nouveau clic sur l'étiquette), ✦ pour poser une question à Claude sur cette démonstration (la discussion de l'élément s'ouvre et la démonstration est jointe ; dans l'édition partagée, elle est jointe à la question copiée pour ton Claude), × ou Échap pour fermer. Un clic ailleurs sur les pages la ferme aussi. En bas : la source (dossier du Drive) et, sur demande, **les corrections que l'agent a apportées aux notes** (faute de calcul, partie illisible complétée…), pour savoir jusqu'où faire confiance au texte. Le texte est un peu plus petit que celui du poly et suit le zoom ; en page sombre, la carte passe en sombre elle aussi.
- **Où s'ouvre la carte** (`src/renderer/demoplace.js`) : la liseuse lit les cadres dessinés sur la page. L'étiquette « Démonstration N » n'est pas imprimée à côté de la fin de son énoncé : elle pend du titre de l'énoncé, environ 50 pt plus bas, et se retrouve souvent à côté du cadre suivant quand l'énoncé est court. L'énoncé est donc le dernier cadre (ou élément) qui commence au moins 20 pt au-dessus de l'étiquette ; pour un exercice, le cadre de son titre. La carte s'ouvre sous ce cadre, en le suivant sur la page suivante quand il est coupé par le saut de page (un cadre coupé n'a pas de bord de ce côté). Un énoncé sans cadre s'arrête au premier blanc, cadre ou titre. Si le cours a sa propre démonstration juste sous l'énoncé, la carte s'ouvre sous elle. Les champs `bottom`, `endPage`, `x0`, `x1` et `proof` des éléments (`src/pdfindex.js`) sont utilisés quand ils sont là. Ces règles ne dépendent d'aucune page ni d'aucun PDF : vérifiées une à une sur les 179 ajouts de Cours Periode 2 (0 erreur, contre 24 avec l'ancienne méthode), puis sur les étiquettes et exercices de chapitres et d'un PDF qui n'avaient pas servi à les mettre au point (chapitres 14 à 19, Cours Periode 1).
- **Onglet Ajouts** (Ctrl+3) : les démonstrations et corrections du **chapitre de la page lue**, sous forme de numéros : une grille pour les démonstrations, une pour les exercices. La liste suit la lecture quand tu changes de chapitre. Le titre et la page s'affichent en survolant un numéro ; un clic ouvre la carte sous son énoncé. Les ajouts de la page lue sont entourés, celui qui est ouvert est plein. Pour chercher un ajout par son titre ou dans un autre chapitre : Ctrl+K.
- **Nouveaux** : quand l'agent a déposé de nouvelles démonstrations, un message le dit en bas de l'écran (« Voir » ouvre l'onglet), l'onglet Ajouts porte une pastille terracotta avec leur nombre et elles sont marquées d'un point terracotta dans la liste (et sur leur onglet dans le PDF) jusqu'à ce que tu cliques « Vu » ; « Voir », dans l'onglet, ouvre le premier, même dans un autre chapitre. Un PDF ouvert pour la première fois ne marque rien comme nouveau.
- **N** : ajout suivant à partir de la page lue (ou de la carte ouverte), **Maj+N** : précédent. La carte s'ouvre et l'écran se place pour montrer le titre de l'énoncé et le début de la carte.
- Dans une discussion vide avec Claude sur un élément qui a une démonstration rédigée, le bouton « Voir la démonstration faite en classe » l'ouvre en un clic.

## Fichiers et sommaire

- **Fichiers** : ouvre un dossier de travail (icône dossier en haut de l'onglet, ou Ctrl+Maj+O) : tous ses PDF (sous-dossiers compris) apparaissent, et l'icône fichier (Ctrl+O) ouvre un PDF seul. Le bouton **horloge** affiche les fichiers récents. **Accès rapide** : glisse jusqu'à quatre fichiers de cet onglet dans la barre du haut, à droite de la recherche, pour passer de l'un à l'autre d'un clic ou avec Alt+1…4. Glisse un onglet pour changer l'ordre, dépose un fichier sur un onglet pour le remplacer quand les quatre places sont prises ; × au survol, clic droit ou clic du milieu pour retirer. La recherche garde sa largeur.
- **Reprise** : un PDF se rouvre à l'endroit exact où tu l'as laissé, pas seulement à la bonne page ; Retour et Avant aussi. Les liens du poly, les post-it, les discussions et les références de Claude (« Proposition 4 [p. 106] ») mènent à l'élément lui-même ; une référence sans nom d'élément reconnu mène à la page. Les dossiers se replient (retenu) ; celui du PDF ouvert reste déplié. L'écran d'accueil propose aussi les fichiers récents.
- **Sommaire** : les signets du PDF. Sans signets, la table des matières imprimée et cliquable ; sans elle non plus (programmes de colle, TD, DM…), les titres repérés par leur police : lignes courtes dans la police des titres, sous le grand titre du document. Pour un programme de colle : « Programme » et ses sections, « Quelques démonstrations à restituer » avec une entrée par démonstration, puis « Exercices » avec le titre de chaque exercice. La section que tu lis est surlignée (ou, si sa branche est repliée, le titre au-dessus). Les branches dépliées sont retenues par PDF. Les liens internes (ancres) et les liens vers d'autres PDF sont cliquables ; Alt+← revient en arrière.

## Claude

- **Une discussion par élément du cours** : chaque définition, proposition, théorème, lemme ou exercice a sa propre discussion. À l'ouverture, le panneau montre celle de l'élément au centre de l'écran (ou une nouvelle) ; son en-tête donne le chapitre, la page et le nom de l'élément (clic : y aller). Avant le premier élément d'un chapitre, la discussion est celle du chapitre (questions générales). Le bouton liste (en haut à gauche du panneau) montre les discussions du poly dans l'ordre du cours ; la pastille orange « → … » propose de passer à l'élément au centre quand tu as fait défiler. **Ctrl+L** ouvre directement la discussion de l'élément au centre, curseur dans la question. Les éléments sont repérés par leurs cadres dessinés (tout encadré, dans tout document : cours, programmes de colle, méthodes, formulaire, cahier de calcul), titre lu dans l'onglet, la bande de titre ou la première ligne, et par le texte pour les éléments sans cadre (« Définition 3. », « Problème 11*. », « Théorème de … »). Ne sont pas des éléments : les « Attention » et « Conseil », les démonstrations rattachées à leur proposition, et la suite d'un cadre coupé par la page ; la première ouverture d'un gros poly prend une dizaine de secondes, ensuite c'est en cache.
- **Questions toutes prêtes** : une discussion vide propose des questions selon l'élément (exercice : « Donne-moi un indice. », « Quel résultat du cours faut-il utiliser ? »… ; théorème : « Explique cet énoncé simplement. »… ; chapitre : « Quelles sont les idées clés de ce chapitre ? »…). Un clic la pose.
- **Passage sélectionné** : sélectionne un passage du PDF ; il est joint à la prochaine question (encadré au-dessus du champ, clic pour le retirer), et un bouton **Demander à Claude** apparaît au-dessus de la sélection : un clic ouvre le panneau, prêt à taper.
- Toutes les références de page des réponses sont cliquables, quelle que soit leur forme (`[p. 12]`, `(p. 64-65)`, `suite p. 125`, `pp. 3-4`, `page 7`, `[autre.pdf p. 40]`), sauf dans les formules et le code. Survole une réponse pour la copier. Pendant qu'elle s'écrit, le panneau la suit, sauf si tu es remonté relire plus haut.
- **Rangement automatique** : si une question porte sur un autre élément que celui au centre de l'écran (ou sur le chapitre en général), Claude la range dans la discussion de cet élément, qui s'ouvre alors ; la question y est marquée « Rangée ici automatiquement ». Les questions sur un même élément se suivent comme une discussion normale, et Claude reçoit les échanges précédents de cet élément à chaque question.
- **Claude agit dans la liseuse** : demande-lui de poser, colorer, annoter, ranger dans un groupe ou retirer un post-it, de changer le classement de l'onglet Post-it, d'ouvrir la démonstration rédigée d'un élément (sur le texte ou sur le plan), de passer en page sombre, de zoomer, d'ouvrir un onglet du panneau de gauche (y compris Ajouts), de surligner un mot dans le poly ou de revenir en arrière. Il le fait aussi de lui-même quand c'est clairement utile, par exemple pour montrer la démo rédigée qui répond à ta question.
- **Sans historique** : l'interrupteur sous la question pose une question qui ne sera pas enregistrée. La réponse s'affiche dans la discussion ouverte, en pointillés, et disparaît quand tu changes de discussion.
- Entrée envoie, Maj+Entrée va à la ligne, le bouton carré arrête la réponse en cours, l'icône corbeille efface la discussion (après confirmation).

## Post-it

Bouton post-it dans la barre du haut, ou Ctrl+M (l'élément de la discussion ouverte si le panneau Claude est ouvert, sinon celui au centre de l'écran). Un post-it dépasse alors de la marge droite de la page, à la hauteur de l'élément, et s'ouvre : choix de la couleur (jaune, orange, rose, vert, bleu, violet), texte libre (enregistré tout seul), « Discussion Claude » pour ouvrir la discussion de l'élément, « Retirer ». Un post-it avec du texte porte des lignes ; survole-le pour lire le texte. Clic sur un post-it pour l'ouvrir, clic droit pour le retirer, Échap pour fermer. Dans l'éditeur, le champ « Groupe » range le post-it dans un groupe à toi ; « Méthodes/Intégrales » en fait un sous-groupe de « Méthodes » (les groupes déjà utilisés sont proposés). L'onglet **Post-it** (Ctrl+4) les affiche en arborescence, avec leur couleur et le début de leur texte, classés au choix : **Cours** (chapitre, section, sous-section, comme le sommaire), **Groupes** (tes groupes et sous-groupes, puis « Sans groupe ») ou **Couleur**. Dans chaque branche, l'ordre est celui du cours ; le nombre de post-it est à droite. Les branches se replient d'un clic, et le classement comme les branches repliées sont retenus. Les post-it apparaissent aussi dans la recherche rapide. Ils sont partagés entre tes PC et suivent leur élément quand le poly change de version.

## Affichage

- **Page sombre** (lune ou Ctrl+D) : affiche les pages du PDF en sombre. Les images (portraits, photos) gardent leurs vraies couleurs. Le réglage est retenu.
- **Thème de la fenêtre** : celui du système par défaut ; « Thème : clair » ou « Thème : sombre » dans les commandes (Ctrl+Maj+P, puis « thème »). Indépendant de la page sombre.
- Plein écran : F11.

## Raccourcis

| Touche | Action |
|---|---|
| Ctrl+K (ou Ctrl+P) | Recherche rapide |
| Alt+1 … Alt+4 | Fichier en accès rapide |
| Ctrl+Maj+P | Toutes les commandes |
| ? ou F1 | Liste des raccourcis |
| Ctrl+O / Ctrl+Maj+O | Ouvrir un PDF / un dossier |
| Ctrl+B | Panneau de gauche |
| Ctrl+1 … Ctrl+4 | Fichiers, Sommaire, Ajouts, Post-it |
| Ctrl+J | Panneau Claude |
| Ctrl+L | Question sur l'élément au centre |
| Ctrl+M | Post-it |
| N / Maj+N | Ajout suivant / précédent |
| P | Démonstration ouverte : texte ou plan |
| Échap | Ferme l'éditeur de post-it, la démonstration, puis la recherche |
| ← / → | Page précédente / suivante |
| Début / Fin | Première / dernière page |
| Ctrl+G | Aller à la page |
| Alt+← / Alt+→ | Retour / avant (même entre deux PDF) |
| Ctrl+F | Chercher dans le PDF (Entrée, ↓ ou F3 : suivant ; Maj+Entrée, ↑ ou Maj+F3 : précédent) |
| Ctrl+molette, Ctrl+ +/− | Zoom |
| Ctrl+0 | Pleine largeur |
| Ctrl+D | Page sombre |
| F11 | Plein écran |

Les raccourcis Ctrl+1…4 et Ctrl+0 marchent aussi sur un clavier AZERTY (sans Maj).

## Partage entre PC

Les discussions et les post-it sont partagés entre tes PC : ils sont enregistrés dans `data/`, dans le dossier OneDrive de la Liseuse, et une question posée sur un PC apparaît sur l'autre dès que OneDrive a synchronisé. Pour qu'un poly ait les mêmes discussions sur les deux PC, il doit être au même endroit dans le dossier utilisateur (par exemple `Bureau\Cahier de Prépa\Maths…`).

**Mise à jour depuis Cahier de Prépa** : à chaque lancement, la Liseuse met à jour en arrière-plan les documents de maths et de physique dans `Bureau\Cahier de Prépa`, rangés comme sur le site. Les nouveaux documents sont ajoutés. Un document modifié sur le site remplace l'ancien, qui est gardé dans `Cahier de Prépa\.anciennes versions`. Un document supprimé du site reste sur le PC. L'état s'affiche dans la barre du haut (survole-le pour le détail, clique pour relancer). La première fois sur chaque PC, la Liseuse demande l'identifiant et le mot de passe Cahier de Prépa ; ils restent sur ce PC, chiffrés par le système (sauf sur Chromebook).

Quand un poly est remplacé, ses discussions sont rattachées aux éléments de la nouvelle version (par le titre, le numéro et le début du texte). Une note en fin de discussion signale que les pages citées avant renvoient à l'ancienne version. Une discussion dont l'élément n'existe plus est gardée dans la liste des discussions, sous « Introuvables dans la nouvelle version du poly ».

La liseuse retient (sur chaque PC) le dernier dossier, le dernier fichier, les fichiers récents, la page de chaque PDF, l'onglet du panneau de gauche, la largeur du panneau Claude et le thème.

## Partager la liseuse (édition partagée)

La liseuse existe en deux éditions, choisies automatiquement :

- **Édition perso** : lancée depuis les sources (`Liseuse.cmd`, `npm start`). Panneau Claude intégré (via Claude Code et ton abonnement), discussions et démonstrations partagées entre tes PC par OneDrive (`data/`).
- **Édition partagée** : l'application installée (`Liseuse Setup x.y.z.exe`), pour la classe. Pas de Claude intégré : chacun connecte **son propre Claude** (Claude Desktop ou Claude Code, avec son compte, gratuit ou payant). Les données (post-it, état) restent sur son PC, dans `%APPDATA%Liseuse`. Chacun se connecte à Cahier de Prépa avec ses propres identifiants.

**Démonstrations** : l'agent de cours-complet copie chaque soir `<cours>.json` dans le dossier Google Drive public « Liseuse - démos » (identifiant dans `src/main.js`, `DEMOS_DRIVE_FOLDER`). L'édition partagée le télécharge au lancement puis toutes les 30 minutes, sans compte Google.

**Connecteur Claude** : dans le panneau Claude (Ctrl+J), « Connecter Claude Desktop » ajoute la liseuse à la configuration de Claude Desktop (il faut ensuite le quitter et le rouvrir) ; « Ajouter à Claude Code » lance `claude mcp add`. Le connecteur (`src/mcp-stdio.cjs`) est un serveur MCP lancé par Claude avec l'exécutable de la liseuse (`ELECTRON_RUN_AS_NODE=1`) ; il parle à la liseuse ouverte par HTTP sur 127.0.0.1 (`src/bridge.js`, port et jeton dans `mcp.json`) et l'ouvre si elle est fermée. Il donne à Claude les mêmes outils que l'agent intégré (`src/tools.js`), plus `get_context` (page, élément au centre, sélection, démonstration ouverte). Une question tapée dans la liseuse est copiée et Claude Desktop s'ouvre : il suffit de coller.

Anthropic n'autorise pas une application tierce à utiliser la connexion claude.ai de ses utilisateurs : d'où le connecteur, qui laisse chacun utiliser son propre Claude, plutôt qu'un Claude intégré pour les autres.

**Publier une version** : augmenter `version` dans `package.json`, mettre à jour `VERSION` et les trois nouveautés dans `src/renderer/news.js` (petite fenêtre montrée une seule fois, au premier lancement de la version), puis `npm run release` (avec `GH_TOKEN` défini, ou `gh auth token`) : l'installeur est publié sur GitHub Releases, et les liseuses installées se mettent à jour seules au lancement suivant. `npm run dist` construit l'installeur dans `dist/` sans le publier. Si l'envoi de l'installeur s'arrête en route (connexion instable), finir à la main : copier `dist/Liseuse Setup x.y.z.exe` en `Liseuse-Setup-x.y.z.exe`, puis `gh release upload vx.y.z Liseuse-Setup-x.y.z.exe dist/latest.yml --clobber`. Sans certificat de signature, Windows SmartScreen affiche « Windows a protégé votre ordinateur » à la première installation : « Informations complémentaires », puis « Exécuter quand même ».

**Mac et Chromebook** : leurs installeurs ne se construisent pas sous Windows. GitHub s'en charge (`.github/workflows/mac-chromeos.yml`) : dès qu'une version est publiée, il construit les quatre fichiers, installe et lance chacun sur une vraie machine Mac ou Linux (`tools/smoke.mjs`), puis les ajoute à la version si les quatre essais passent. À la main : `gh workflow run mac-chromeos.yml -f tag=vx.y.z`. Chaque envoi de code qui touche à l'application fait les mêmes essais, sans rien publier.

Test de l'édition partagée depuis les sources : `LISEUSE_EDITION=partagee` (avec `LISEUSE_USERDATA` pour ne pas toucher à ton état), `LISEUSE_DEMOS_NOW=1` pour télécharger les démonstrations tout de suite.

## Consignes de l'agent

L'agent utilise Opus avec une réflexion poussée (`effort: 'high'`), et Sonnet si Opus n'est pas disponible (`src/agent.js`).

`consignes.md` contient la « mémoire » de l'agent : réponses courtes et directes (la première phrase répond, pas d'introduction ni de résumé), niveau d'explication, rigueur (s'appuyer d'abord sur les définitions, propriétés et exercices du cours ; méthodes alternatives seulement si elles simplifient et apprennent quelque chose), et pour les exercices un indice seulement, la solution uniquement sur demande explicite. Le fichier est relu à chaque question : on peut le modifier sans relancer la liseuse. Les règles de rangement des questions sont dans `src/agent.js`.

## Comment l'agent lit

Il ne reçoit pas le PDF entier. Il connaît le fichier et la page affichés, puis utilise des outils en lecture seule :

| Outil | Rôle |
|---|---|
| `list_pdfs` | PDF du dossier de travail |
| `list_items` | définitions, propositions, exercices… avec leur page |
| `get_outline` | sommaire avec numéros de page (ou ancres nommées) |
| `read_pages` | texte de quelques pages |
| `search_text` | recherche dans un PDF ou dans tout le dossier |
| `get_page_links` | liens d'une page : ancres internes, autres PDF, web |
| `resolve_anchor` | page d'une ancre nommée |
| `show_page` | affiche une page à l'utilisateur |
| `rattacher` | range la question dans la discussion d'un autre élément ou du chapitre |
| `WebFetch` | ouvre un lien web cité dans le cours |
| `list_postits` | post-it du PDF affiché |
| `postit` | pose, modifie (couleur, texte, groupe) ou retire un post-it |
| `list_demos`, `read_demo` | démonstrations et corrections rédigées (`data/demos/`) |
| `open_demo` | ouvre ou ferme la carte d'une démonstration, sur le texte ou le plan |
| `set_view` | page sombre, zoom, panneau de gauche et onglet, classement des post-it, surlignage d'un mot, retour/avant |

Les actions passent par la fenêtre (événement `action`, fonction `agentAction` de `src/renderer/chat.js`), qui les exécute comme un clic de l'étudiant. Il ne peut ni écrire de fichier ni lancer de commande. Les réglages, CLAUDE.md et hooks de Claude Code ne sont pas chargés (`settingSources: []`) : le comportement est fixé par `consignes.md`.

## Fichiers

- `src/main.js` : processus principal Electron (fenêtre, dialogues, liens, état, partage des discussions, Cahier de Prépa).
- `src/agent.js` : l'agent intégré (Claude Agent SDK, édition perso) ; chargé à la première question seulement.
- `src/tools.js` : les outils de la liseuse pour Claude, communs à l'agent intégré et au connecteur.
- `src/bridge.js`, `src/mcp-stdio.cjs` : le connecteur pour son propre Claude (édition partagée) ; `src/drivesync.js` : démonstrations depuis le Drive public.
- `src/pdfindex.js` : extraction du texte, du sommaire et des éléments du cours (pdf.js, chargé au premier PDF lu ; les 6 derniers PDF lus restent en mémoire).
- `src/cahier.js`, `src/remap.js` : mise à jour depuis Cahier de Prépa, et rattachement des discussions à la nouvelle version d'un poly.
- `src/renderer/` : l'interface, en modules ES :
  - `app.js` démarrage ; `core.js` état partagé, événements, commandes, petits outils d'interface ;
  - `viewer.js` visionneuse pdf.js (ouverture, historique, zoom, page sombre, recherche, liens entre PDF) ;
  - `sidebar.js` panneau de gauche (fichiers, récents, sommaire) ; `demos.js` démonstrations rédigées (étiquettes, onglets, cartes, onglet Ajouts, N / Maj+N), `demoplace.js` où s'ouvre la carte (géométrie des cadres de la page, sans DOM : les tests l'utilisent tel quel) ; `postits.js` post-it ;
  - `chat.js` panneau Claude ; `store.js` enregistrement des discussions ; `markdown.js` Markdown et KaTeX ;
  - `palette.js` recherche rapide ; `keys.js` raccourcis, aide, thème ; `cdp.js` Cahier de Prépa ;
  - `index.html`, `style.css` (couleurs, espacements et tailles de texte en variables CSS en tête du fichier, thème clair et sombre).

## Rapidité

- La fenêtre s'affiche dès que la première image est prête (pas d'éclair blanc). Le SDK de l'agent et pdf.js côté processus principal ne sont chargés qu'à leur premier usage.
- pdf.js ne dessine que les pages proches de l'écran et garde un petit nombre de pages dessinées ; chaque page est limitée à environ 4 millions de pixels, une image nette de la partie visible prenant le relais quand on zoome fort. Le texte d'une page n'est demandé qu'une fois à pdf.js et partagé entre les étiquettes de démonstration, la position des cartes et les polices.
- Markdown et KaTeX (le plus gros morceau de l'interface) ne sont chargés que lorsqu'il faut afficher une réponse ou une démonstration ; chaque formule n'est mise en forme qu'une fois (cache), une réponse en cours d'écriture est redessinée au plus toutes les 80 ms.
- Le sommaire et l'arborescence des fichiers ne construisent une branche qu'à son premier dépliage.
- Les cadres d'une page ne sont lus (opérations de dessin de pdf.js) que pour les pages qui ont une démonstration rédigée, une fois, puis gardés en cache ; les cartes et onglets n'animent que l'opacité et la position.

## Tests et captures

Variables d'environnement, toutes inactives par défaut, pour lancer une instance de test sans toucher aux données réelles :

- `LISEUSE_USERDATA=<dossier>` : autre dossier pour l'état et les caches de ce PC ;
- `LISEUSE_DATA=<dossier>` : autre dossier partagé (copie de `data/`) pour les discussions, post-it et démonstrations ;
- `LISEUSE_NO_CDP=1` : pas de mise à jour Cahier de Prépa ;
- `LISEUSE_SCRIPT=<fichier.mjs>` : module lancé dans le processus principal une fois la fenêtre créée ; sa fonction par défaut reçoit `{ win, js, capture, sleep, uptime }` (`js(code)` exécute du code dans la fenêtre, `capture(nom)` écrit une capture PNG dans `LISEUSE_CAPTURE`), puis l'application se ferme (sauf avec `LISEUSE_KEEP=1`). Les messages de la console de la fenêtre sont recopiés dans la sortie.
- `LISEUSE_DEBUG=1` : affiche les événements de l'agent.

Limite : un PDF scanné (images sans texte) n'est pas lisible par l'agent.
