import type { DemoLibrary } from './types';

const midterm = { namespace: 'exam', name: 'Partiel' } as const;
const topic = (name: string) => ({ namespace: 'topic', name }) as const;

export const demoLibrary: DemoLibrary = {
  courses: {
    physics: { name: 'Physique : ondes', icon: '🌊', color: '#3478c7' },
    economics: { name: 'Économie', icon: '📈', color: '#4b7c58' },
    history: { name: 'Histoire contemporaine', icon: '🏛️', color: '#7d5aa8' },
  },
  notes: [
    {
      id: 'demo-start',
      course: null,
      title: 'Commencez ici',
      daysAgo: 0,
      pinned: true,
      markdown: `Voici la bibliothèque d’un étudiant en milieu de semestre : trois cours, une douzaine de notes, quelques tâches. Modifiez tout ce que vous voulez.

> [!info] Rien n’est conservé ici. Recharger la page remet tout à zéro.

## À essayer

- [ ] Appuyez sur / sur une ligne vide pour insérer un bloc.
- [ ] Tapez [[ pour créer un lien vers une autre note.
- [ ] Appuyez sur ⌘K (Ctrl K) et cherchez « amorti ».
- [ ] Ouvrez le Graphe dans la barre latérale pour voir comment les notes se relient.
- [ ] Ouvrez Tâches pour voir ce qui est à rendre cette semaine.
- [ ] Faites un clic droit sur une note pour l’exporter en Word, HTML ou Markdown.

Pour commencer : [[Oscillations amorties|demo-damped]].

## Uniquement dans l’app Mac

L’enregistrement et la transcription des cours, les fiches, les synthèses, les questions sur vos notes, l’import PDF et Word, les sauvegardes, et une bibliothèque qui reste sur votre disque.`,
    },
    {
      id: 'demo-harmonic',
      course: 'physics',
      section: 'Oscillations',
      title: 'Oscillateur harmonique',
      daysAgo: 16,
      tags: [topic('Oscillations'), midterm],
      markdown: `Un système oscille de façon harmonique quand la force de rappel est proportionnelle au déplacement.

$$
m\\ddot{x} = -kx
$$

La solution est $x(t) = A\\cos(\\omega_0 t + \\varphi)$, avec $\\omega_0 = \\sqrt{k/m}$.

## À retenir

- La période ==ne dépend pas de l’amplitude==.
- L’énergie passe de cinétique à potentielle, et le total est constant.
- Un pendule n’est harmonique qu’aux petits angles.

Les systèmes réels perdent de l’énergie : voir [[Oscillations amorties|demo-damped]].`,
    },
    {
      id: 'demo-damped',
      course: 'physics',
      section: 'Oscillations',
      title: 'Oscillations amorties',
      daysAgo: 2,
      tags: [topic('Oscillations'), midterm],
      markdown: `Le frottement retire de l’énergie au système à chaque cycle. On part de l’[[Oscillateur harmonique|demo-harmonic]] et on ajoute une force proportionnelle à la vitesse.

$$
\\ddot{x} + 2\\gamma\\dot{x} + \\omega_0^2 x = 0
$$

## Les trois régimes

| Régime | Condition | Comportement |
| --- | --- | --- |
| Pseudo-périodique | $\\gamma < \\omega_0$ | Oscille, avec une amplitude qui décroît |
| Critique | $\\gamma = \\omega_0$ | Retour le plus rapide, sans dépassement |
| Apériodique | $\\gamma > \\omega_0$ | Retour lent, sans oscillation |

> [!important] À l’examen : savoir reconnaître le régime sur un graphique.

La suspension d’une voiture est réglée près de l’**amortissement critique**. Si l’on ajoute une force d’entraînement, l’amortissement limite aussi la [[Résonance|demo-resonance]].`,
      map: {
        title: 'Régimes d’amortissement',
        root: 'Amortissement',
        branches: ['Pseudo-périodique', 'Critique', 'Apériodique'],
      },
    },
    {
      id: 'demo-resonance',
      course: 'physics',
      section: 'Oscillations',
      title: 'Résonance',
      daysAgo: 1,
      tags: [topic('Oscillations')],
      markdown: `Si l’on entraîne un oscillateur près de sa fréquence propre, l’amplitude augmente jusqu’à ce que les pertes compensent l’énergie fournie.

- Faible amortissement : un pic haut et étroit.
- Fort amortissement : un pic bas et large.

Le facteur de qualité vaut $Q = \\omega_0 / 2\\gamma$.

> [!warn] Le pont de Tacoma est souvent cité comme exemple de résonance. Il s’agissait surtout de flottement aéroélastique : à éviter dans une copie.

Les formules viennent des [[Oscillations amorties|demo-damped]]. La même idée explique les [[Ondes stationnaires|demo-standing]].`,
    },
    {
      id: 'demo-standing',
      course: 'physics',
      section: 'Ondes',
      title: 'Ondes stationnaires',
      daysAgo: 5,
      tags: [topic('Ondes')],
      markdown: `Deux ondes identiques de sens opposés s’additionnent en un motif qui ne se déplace pas.

Sur une corde de longueur $L$ fixée aux deux bouts :

$$
f_n = \\frac{n v}{2L}
$$

- Les **nœuds** ne bougent jamais.
- Les **ventres** bougent le plus.

Une corde de guitare est un ensemble de ces modes, chacun étant un cas de [[Résonance|demo-resonance]].`,
    },
    {
      id: 'demo-lab',
      course: 'physics',
      section: 'Ondes',
      title: 'TP 3 : un pendule amorti',
      daysAgo: 4,
      tags: [topic('TP')],
      markdown: `**But :** mesurer $\\gamma$ pour un pendule dans l’air, puis dans l’eau.

1. Lâcher à 10° et filmer 20 oscillations.
2. Relever l’amplitude une oscillation sur deux.
3. Tracer $\\ln A$ en fonction du temps. La pente vaut $-\\gamma$.

## Résultats

| Milieu | Pente (1/s) | Régime |
| --- | --- | --- |
| Air | -0,012 | Pseudo-périodique |
| Eau | -0,31 | Pseudo-périodique |

- [x] Tracer les deux séries
- [ ] Ajouter les barres d’erreur
- [ ] Comparer avec la théorie dans Oscillations amorties

Cette dernière ligne cite une note sans la relier. Ouvrez cette note, puis son onglet Liens, pour les connecter.`,
    },
    {
      id: 'demo-elasticity',
      course: 'economics',
      section: 'Marchés',
      title: 'Élasticité-prix de la demande',
      daysAgo: 9,
      tags: [topic('Marchés'), midterm],
      markdown: `Mesure la réaction de la quantité demandée à une variation du prix.

$$
E_d = \\frac{\\%\\Delta Q}{\\%\\Delta P}
$$

- $|E_d| > 1$ : élastique. Une hausse du prix réduit la recette.
- $|E_d| < 1$ : inélastique. Une hausse du prix augmente la recette.

La demande est moins élastique quand il y a peu de substituts, ou peu de temps pour s’adapter. C’est ce qui décide qui paie vraiment une taxe : [[Incidence fiscale|demo-tax]].`,
    },
    {
      id: 'demo-tax',
      course: 'economics',
      section: 'Marchés',
      title: 'Incidence fiscale',
      daysAgo: 7,
      tags: [topic('Marchés')],
      markdown: `Celui qui verse la taxe à l’État n’est pas toujours celui qui la supporte.

> [!important] La charge pèse surtout sur le côté ==le moins élastique== du marché.

Exemple : la taxe sur le tabac est versée par le vendeur et supportée surtout par les fumeurs. Voir [[Élasticité-prix de la demande|demo-elasticity]].`,
    },
    {
      id: 'demo-inflation',
      course: 'economics',
      section: 'Macro',
      title: 'Inflation et taux d’intérêt',
      daysAgo: 3,
      tags: [topic('Macro')],
      markdown: `Une banque centrale relève son taux pour freiner la dépense et faire baisser l’inflation.

Le taux réel vaut à peu près $r = i - \\pi$ : le taux nominal moins l’inflation.

1. Le taux directeur augmente.
2. Le crédit coûte plus cher : ménages et entreprises empruntent moins.
3. La demande ralentit, et les prix suivent avec retard.

Pour le cas où la monnaie perd toute sa valeur, voir [[L’hyperinflation de Weimar, 1923|demo-weimar]].`,
    },
    {
      id: 'demo-versailles',
      course: 'history',
      section: 'L’entre-deux-guerres',
      title: 'Le traité de Versailles',
      daysAgo: 12,
      tags: [topic('Entre-deux-guerres')],
      markdown: `Signé le 28 juin 1919.

- L’Allemagne perd des territoires et ses colonies.
- Son armée est limitée à 100 000 hommes.
- L’article 231 la rend responsable des dommages, ce qui fonde juridiquement les réparations.

L’économiste J. M. Keynes critique ces conditions la même année dans *Les Conséquences économiques de la paix*.

Suite : [[L’hyperinflation de Weimar, 1923|demo-weimar]].`,
    },
    {
      id: 'demo-weimar',
      course: 'history',
      section: 'L’entre-deux-guerres',
      title: 'L’hyperinflation de Weimar, 1923',
      daysAgo: 6,
      tags: [topic('Entre-deux-guerres'), midterm],
      markdown: `En janvier 1923, les troupes françaises et belges occupent la Ruhr après des retards de livraison au titre des réparations. Le gouvernement paie les ouvriers en grève avec de la monnaie fraîchement imprimée.

> [!info] En novembre 1923, un dollar valait environ 4 200 milliards de marks.

Le Rentenmark, introduit en novembre, met fin à la crise. L’épargne en marks est anéantie, tandis que les débiteurs y gagnent.

**Piste de dissertation :** est-ce une conséquence des réparations (voir [[Le traité de Versailles|demo-versailles]]) ou un choix politique ? Le mécanisme est dans [[Inflation et taux d’intérêt|demo-inflation]].`,
    },
    {
      id: 'demo-quick',
      course: null,
      title: 'Questions pour la permanence',
      daysAgo: 0,
      markdown: `- L’examen porte-t-il aussi sur les ondes dans les tuyaux, ou seulement sur les cordes ?
- A-t-on droit à une page de formules ?`,
    },
  ],
  tasks: [
    {
      title: 'Finir le compte rendu du TP 3',
      course: 'physics',
      dueIn: 1,
      priority: 'high',
      notes: ['demo-lab'],
    },
    {
      title: 'Exercices, série 4',
      course: 'physics',
      dueIn: 3,
      weekly: true,
      notes: ['demo-damped', 'demo-resonance'],
    },
    {
      title: 'Plan de la dissertation sur Weimar',
      course: 'history',
      dueIn: 6,
      priority: 'medium',
      notes: ['demo-weimar', 'demo-versailles'],
    },
    {
      title: 'Lire le chapitre sur la politique monétaire',
      course: 'economics',
      dueIn: 2,
      notes: ['demo-inflation'],
    },
    { title: 'Rendre les livres', course: 'history', dueIn: -1, done: true },
  ],
};
