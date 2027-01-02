<p align="center">
  <img src="./assets/branding/notabene-icon-master.png" alt="Icône de l’app NotaBene" width="128" height="128">
</p>

<h1 align="center">NotaBene</h1>

<p align="center">
  <strong>Vos notes. Votre Mac. Votre intelligence.</strong>
</p>

<p align="center">
  Une app de prise de notes pour Mac, pensée pour les étudiants. Prenez des
  notes en cours, rangez-les par matière et transformez-les en supports de
  révision — tout reste sur votre Mac.
</p>

<p align="center">
  <img alt="Plateforme : macOS 15+" src="https://img.shields.io/badge/macOS-15%2B-111827?style=flat-square&logo=apple&logoColor=white">
  <img alt="Construit avec Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white">
  <a href="https://github.com/kilianvivien/NotaBene/releases/tag/v2.1.1"><img alt="Dernière version : 2.1.1" src="https://img.shields.io/badge/version-2.1.1-22C55E?style=flat-square"></a>
  <a href="./LICENSE"><img alt="Licence : Apache 2.0" src="https://img.shields.io/badge/licence-Apache--2.0-3B82F6?style=flat-square"></a>
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>Français</strong>
</p>

<p align="center">
  <a href="#télécharger"><strong>Télécharger</strong></a> ·
  <a href="https://notabene-demo.vercel.app"><strong>Essayer la démo</strong></a> ·
  <a href="#nouveautés-de-la-21">Nouveautés</a> ·
  <a href="#fonctionnalités">Fonctionnalités</a> ·
  <a href="#confidentialité">Confidentialité</a> ·
  <a href="#compiler-depuis-les-sources">Compiler</a>
</p>

![NotaBene 2.0 en français : la barre latérale flottante avec les cours et la bibliothèque, une note de cours de droit sur sa page papier sous une barre de mise en forme en verre, et le panneau Interroger qui explique le passage le plus difficile de la note](./assets/screenshots/notabene-2.0.0.png)

## En bref

NotaBene accompagne un cours, de l’amphi jusqu’à l’examen.

| Quand                | Ce que fait NotaBene                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pendant le cours** | Écrivez vite et, si vous le souhaitez, enregistrez. Chaque paragraphe garde le moment où il a été tapé : vous réécoutez ce qui a été dit à son sujet. |
| **Après le cours**   | Rangez vos notes par cours, section et étiquette. Reliez-les avec des `[[liens wiki]]`. Transformez un polycopié PDF ou Word en note modifiable.      |
| **Avant l’échéance** | Voyez ce qui est à rendre : tâches avec rappels et répétitions, depuis et vers Calendrier d’Apple, Moodle ou Canvas.                                  |
| **Avant l’examen**   | Révisez à partir de ce que vous avez écrit : recherche instantanée, fiches (dans l’app ou Anki), cartes mentales, fiches de révision, podcasts et IA. |

- **L’IA est facultative.** Tout le reste fonctionne sans compte, sans
  abonnement et sans connexion.
- **Votre bibliothèque est un dossier sur votre Mac.** Pas de cloud, pas de
  pistage, rien n’est envoyé sans que vous le demandiez.
- **Pour qui :** d’abord les étudiants, mais aussi les doctorants et les
  chercheurs — importez une bibliothèque Obsidian, Markdown ou Notion,
  rédigez de longs documents avec notes de bas de page et annotez des PDF.
- **Ce que ce n’est pas :** pas de version iPhone, iPad ou web, pas de
  synchronisation et pas de travail à plusieurs. La
  [démo web](https://notabene-demo.vercel.app) sert seulement à essayer l’app.

## Télécharger

### **[⬇ NotaBene 2.1.1 pour Apple silicon (.dmg)](https://github.com/kilianvivien/NotaBene/releases/download/v2.1.1/NotaBene_2.1.1_aarch64.dmg)**

Nécessite **macOS 15 Sequoia ou plus récent** ; conçu pour macOS 26 Tahoe.

**Juste envie de voir ?** [Essayez la démo dans votre navigateur](https://notabene-demo.vercel.app),
avec une bibliothèque d’exemple à explorer. Rien de ce que vous y écrivez
n’est conservé ; l’IA et l’enregistrement sont réservés à l’app Mac. Il faut
une fenêtre de la taille d’un écran d’ordinateur.

> [!IMPORTANT]
> **Premier lancement.** L’app n’est pas notariée par Apple : macOS peut la
> bloquer la première fois. Ouvrez Réglages Système → Confidentialité et
> sécurité et choisissez **Ouvrir quand même**.

> [!WARNING]
> **Encore sous macOS 13 ou 14 ?** Gardez
> [NotaBene 1.9.0](https://github.com/kilianvivien/NotaBene/releases/tag/v1.9.0).
> Son système de mise à jour ne sait pas quelle version de macOS vous
> utilisez : il proposera quand même la 2.0.0, qui ne s’ouvre pas sur ces
> versions. Ignorez cette mise à jour.

**Mises à jour.** NotaBene se met à jour tout seul (depuis la 1.4.9). Il
vérifie après le lancement puis toutes les quelques heures, installe pendant
que vous travaillez et redémarre quand vous le décidez. Chaque téléchargement
est vérifié avec la signature de NotaBene. **Faites une sauvegarde (⌘⇧B)
avant de passer à la 2.0 :** elle convertit la bibliothèque dans un format
que les versions précédentes ne peuvent que lire.

**Premiers pas.** Au premier lancement, une courte visite guidée vous
demande comment commencer : importer vos notes, découvrir un cours
d’exemple ou partir de zéro. Aide → Aide NotaBene (⇧⌘/) explique le reste.

## Nouveautés de la 2.1

- **Votre propre agent (expérimental).** Utilisez Mistral Vibe ou Codex dans
  le panneau d’IA, avec votre compte et sans clé API. Il demande avant chaque
  modification, et un tour entier s’annule en une fois.
- **Ouverture sur votre dernière note**, avec des enregistrements
  automatiques plus légers.
- **Une meilleure recherche.** Choisissez le modèle qui lit vos notes pour la
  recherche par le sens, retrouvez les notes qui contiennent la plupart de vos
  mots, et recevez une suggestion quand un mot est mal orthographié.
- **Interroger montre ses passages.** Cliquez sur une référence pour ouvrir la
  note au passage cité.
- **Après le cours,** la transcription en ligne envoie plusieurs parties à la
  fois et reprend les noms de vos diapositives, et la relecture affiche ses
  résultats au fur et à mesure.
- **Vos refus sont retenus :** les suggestions que vous écartez ne reviennent
  plus.

Tout le détail dans les [notes de version 2.1.0](https://github.com/kilianvivien/NotaBene/releases/tag/v2.1.0) (en anglais).
La nouvelle interface, le graphe repensé et la recherche par le sens sont
arrivés avec la [2.0.0](https://github.com/kilianvivien/NotaBene/releases/tag/v2.0.0).

## Fonctionnalités

### Écrire

- **Un éditeur riche** avec raccourcis Markdown, menu `/`, tableaux,
  encadrés, code, mathématiques LaTeX, notes de bas de page et de fin,
  rechercher-remplacer, plan du document et objectifs de nombre de mots.
- **Des dessins modifiables** (Excalidraw), des pièces jointes et des pages
  web enregistrées.
- **Écrire plus vite.** Les abréviations se développent pendant la frappe
  (`tvi` → « théorème des valeurs intermédiaires »). La complétion apprend le
  vocabulaire de chaque cours : Tab pour accepter, rien n’est inséré tout
  seul.
- **Clic droit** sur un mot ou une sélection pour la mise en forme, les
  liens, le vocabulaire, et _Corriger_ ou _Reformuler la sélection_ avec l’IA
  (vous validez la proposition).
- **Choisissez votre barre d’outils** dans Réglages → Apparence : les outils
  qui restent dans la barre et ceux qui passent dans son menu.

### Pendant le cours

| Fonction                    | Comment ça marche                                                                                                                                                                      |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Enregistrement** ⌥⌘R      | Un clic sur le micro démarre tout de suite. Chaque paragraphe tapé pendant l’enregistrement reçoit un repère qui rejoue l’audio deux secondes avant. L’audio reste sur votre Mac.      |
| **Emploi du temps**         | Donnez ses séances à un cours, à la main ou depuis un fichier de calendrier. Juste avant un cours, une ligne dans la barre latérale (⇧⌥⌘L) ouvre la note du jour.                      |
| **Diapositives à côté**     | ⌥⌘Y affiche un PDF joint à côté de l’éditeur ; ⌥⌘[ et ⌥⌘] tournent les pages pendant que vous tapez. Chaque paragraphe garde sa diapositive, qui suit l’enregistrement à la réécoute.  |
| **Transcription** ⇧⌥⌘R      | Transformez un enregistrement en texte, dans la note ou dans une note liée. Chaque paragraphe rejoue son audio, et les mots incertains sont surlignés pour relecture.                  |
| **Relecture de cours** ⇧⌥⌘A | Comparez vos notes avec ce qui a été dit : points manqués, moments soulignés par l’enseignant, travail annoncé. Vous acceptez ou ignorez chacun ; elle ne fait qu’ajouter à vos notes. |
| **Dictée en direct** ⇧⌥⌘S   | Parlez, et le texte s’écrit au curseur grâce à Voxtral 3.1 de Mistral, avec votre propre clé. Lancez-la depuis le menu à côté du micro. Aucun audio n’est conservé.                      |

La transcription tourne sur votre Mac avec la reconnaissance vocale d’Apple
(macOS 26 ou plus récent). Mistral Voxtral 3.1 et Albert API sont des moteurs
en ligne facultatifs, utilisés avec votre clé et seulement quand vous lancez
une transcription.

### Ranger et retrouver

- **Cours, sections, étiquettes et dossiers intelligents.** Les étiquettes
  se combinent ; déplacez, étiquetez ou fusionnez des notes par lots.
- **Recherche** dans les titres, le texte, les étiquettes et les cours, sans
  tenir compte des accents, avec des filtres comme
  `course:Analyse has:drawing after:2026-01-01`, des `"phrases exactes"`,
  des `-exclusions` et `OR`. Elle trouve aussi le texte des PDF et
  diapositives joints.
- **La recherche par le sens** ajoute les notes qui disent la même chose
  autrement, après les résultats par mots. Réglages → Général choisit ce qui
  lit vos notes : le modèle d’Apple (par défaut), multilingual-e5-small (un
  téléchargement de 135 Mo, sur votre Mac) ou Mistral Embed (vos notes sont
  envoyées à Mistral, avec votre clé).
  ⌘K cherche à la fois dans les notes et les commandes.
- **Notes proches** dans l’onglet Liens de l’inspecteur, chacune avec la
  raison de sa suggestion, ainsi que les endroits où une autre note cite
  celle-ci sans lien.
- **Tâches** avec sous-tâches, échéances, rappels et répétitions. Import et
  export `.ics`, ou abonnement à un calendrier d’école par son lien.
- **Imports.** Importez un coffre Obsidian, un dossier Markdown ou un export
  Notion (⇧⌥⌘O), avec un aperçu d’abord et les liens conservés. Convertissez
  PDF, Word, PowerPoint, Excel, EPUB et d’autres en notes modifiables (⌘⇧O),
  avec reconnaissance de texte pour les documents scannés.

### Voir comment vos notes se relient

Le **graphe** (Présentation → Graphe, ⌥⇧⌘G) cartographie votre bibliothèque
par cours.

- Chaque cours est une zone colorée ; plus une note est longue, plus son
  point est gros.
- Les traits montrent les liens, les pointillés les endroits où une note en
  cite une autre.
- **Proches par le sens** (dans Filtres) trace des courbes entre des notes
  qui traitent des mêmes idées sans être liées.
- Un clic affiche les détails et les liens d’une note ; un double-clic
  l’ouvre.
- Déplacez, zoomez, filtrez par cours, étiquette ou date, et trouvez une
  note par son nom.
- Avec un fournisseur d’IA : _Suggérer des liens_, un _Résumé rapide_, et
  Interroger ou Synthétiser une note et ses liens. Vous validez chaque lien
  avant qu’il soit écrit.

### Réviser

- **Interroger** une note, un cours ou toute la bibliothèque. Les réponses
  citent leurs sources, y compris le moment du cours où quelque chose a été
  dit.
- **Fiches**, révisées dans l’app ou exportées vers Anki.
- **Cartes mentales et schémas** qui expliquent étapes, décisions et
  dépendances. Ils restent modifiables et s’exportent avec la note.
- **Fiches de révision** qui rassemblent plusieurs notes, et **Définir**
  pour un terme dans son contexte.
- **Écouter** une note lue à voix haute ou en podcast, avec les voix de
  macOS, des voix neuronales sur l’appareil ou des voix en ligne.

### L’IA selon vos règles

| Vous choisissez              | Options                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Un fournisseur, ou aucun** | Anthropic, OpenAI, Mistral, Albert API, Gemini, OpenRouter, Ollama, LM Studio, Apple Intelligence, ou tout point d’accès compatible OpenAI |
| **Un modèle**                | Choisi dans la liste de chaque fournisseur, dans Réglages → Fournisseurs IA. Les clés sont rangées dans le trousseau de macOS.             |
| **Uniquement en local**      | Ollama, LM Studio et Apple Intelligence (macOS 27) tournent sur votre Mac.                                                                 |
| **Ce qui est écrit**         | Les modifications de l’IA sont des propositions que vous relisez. Tout ce que renvoie un modèle est vérifié avant d’atteindre une note.    |

**L’Agent** s’occupe des tâches en plusieurs étapes — « étiquette toutes les
notes des cours de cette semaine », « relie ces notes entre elles », « fais
des fiches pour le chapitre 3 ». Il planifie d’abord, attend votre accord
pour les plans importants ou destructifs, et chaque exécution s’annule en
une fois. Il ne peut jamais rien supprimer définitivement.

**MCP.** Un serveur local protégé par jeton
([Model Context Protocol](https://modelcontextprotocol.io/)) permet à Claude,
Codex, Mistral Vibe et d’autres assistants de chercher, lire et modifier vos
notes avec les mêmes 33 outils et les mêmes règles de sécurité. À configurer
dans Réglages → Accès agent.

### En sécurité

- Enregistrement automatique, historique des versions et sauvegardes (⌘⇧B)
  que vous pouvez restaurer.
- Export en Markdown, HTML, PDF, Word et Anki, pour une note, un cours ou une
  sélection. L’export manuscrit ajoute une page de titre, une table des
  matières et une numérotation.
- Les clés d’API n’apparaissent jamais dans un export ou une sauvegarde. Les
  données de localisation sont retirées des images.

## Confidentialité

Pas de compte, de synchronisation, de télémétrie, de statistiques ni de
publicité. NotaBene ne se connecte que pour :

- les fournisseurs d’IA que vous configurez, et la transcription ou les voix
  en ligne si vous les choisissez ;
- Mistral Embed, si vous le choisissez pour la recherche par le sens : il reçoit
  vos notes au fil des modifications, et vos recherches ;
- les téléchargements de modèles que vous lancez, et les pages web ou
  recherches web que vous demandez ;
- les calendriers auxquels vous êtes abonné (au lancement et quand vous
  actualisez) ;
- la vérification des mises à jour.

Les modèles locaux et Apple Intelligence restent sur votre Mac.

## Configuration requise

| Fonction                                   | Nécessite                                                        |
| ------------------------------------------ | ---------------------------------------------------------------- |
| NotaBene 2.1                               | macOS 15 Sequoia ou plus récent, Apple silicon                   |
| Transcription sur l’appareil               | macOS 26 Tahoe ou plus récent (ou un moteur en ligne et une clé) |
| Apple Intelligence comme fournisseur d’IA  | macOS 27                                                         |
| Recherche par le sens, Proches par le sens | Le modèle d’Apple pour votre langue, ou celui que vous choisissez |

L’app est signée ad hoc et n’est pas notariée. Voir la
[politique de sécurité](./SECURITY.md) et les
[mentions tierces](./THIRD_PARTY_NOTICES.md) (en anglais).

---

## Compiler depuis les sources

La documentation technique est en anglais : voir
[Build from source](./README.md#build-from-source),
[Development](./README.md#development) et
[Contributing](./README.md#contributing). Les contributions sont les
bienvenues, en anglais ou en français ; tout texte visible dans l’app doit
exister dans les deux langues.

## Remerciements et licence

NotaBene repose sur le travail de nombreux projets libres, listés avec leurs
licences dans [Acknowledgements](./README.md#acknowledgements) et
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

NotaBene est distribué sous [licence Apache 2.0](./LICENSE).
