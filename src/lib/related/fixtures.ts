/**
 * A labelled library for *Related notes*: for each note, the ones a student
 * would want to be shown. Built against the easy answer — there are related
 * pairs across courses, notes of one course that have nothing to do with each
 * other, and the words every lecture uses.
 *
 * `held` notes were written with the rest and never looked at while tuning.
 */
export interface RelatedFixture {
  id: string;
  course: string;
  title: string;
  markdown: string;
  related: string[];
  held?: boolean;
}

export const RELATED_FIXTURES: RelatedFixture[] = [
  // Biology: photosynthesis and respiration belong together; mitosis does not.
  {
    id: 'photosynthesis',
    course: 'biology',
    title: 'Photosynthesis',
    markdown:
      '# Light reactions\n\nChlorophyll in the thylakoid membrane captures photons. The electron transport chain builds a proton gradient, and ATP synthase uses it.\n\n# Calvin cycle\n\nRubisco fixes carbon dioxide into sugars.',
    related: ['respiration', 'chemiosmosis'],
  },
  {
    id: 'respiration',
    course: 'biology',
    title: 'Cellular respiration',
    markdown:
      'Glycolysis, then the Krebs cycle in the mitochondrion. The electron transport chain pumps protons, and ATP synthase makes ATP from the gradient.',
    related: ['photosynthesis', 'chemiosmosis'],
  },
  {
    id: 'chemiosmosis',
    course: 'biochemistry',
    title: 'Week 6 — chemiosmosis',
    markdown:
      'Mitchell: a proton gradient across a membrane stores energy. ATP synthase turns as protons flow back. Seen in mitochondria and in the thylakoid.',
    related: ['photosynthesis', 'respiration'],
  },
  {
    id: 'mitosis',
    course: 'biology',
    title: 'Mitosis',
    markdown:
      'Prophase, metaphase, anaphase, telophase. Chromosomes align on the plate and sister chromatids separate.\n\nExample in class: onion root cells.',
    related: ['meiosis'],
  },
  {
    id: 'meiosis',
    course: 'biology',
    title: 'Meiosis and gametes',
    markdown:
      'Two divisions. Homologous chromosomes pair, crossing over happens in prophase, and chromatids separate in the second anaphase.',
    related: ['mitosis'],
  },
  // Economics, and a history note that is about the same thing.
  {
    id: 'elasticity',
    course: 'economics',
    title: 'Price elasticity of demand',
    markdown:
      'Percentage change in quantity demanded over percentage change in price. Inelastic demand: insulin, tobacco. Substitutes make demand elastic.',
    related: ['tax-incidence'],
  },
  {
    id: 'tax-incidence',
    course: 'economics',
    title: 'Who pays a tax',
    markdown:
      'Incidence falls on the less elastic side of the market. With inelastic demand, as for tobacco, buyers bear most of the tax through a higher price.',
    related: ['elasticity'],
  },
  {
    id: 'keynes',
    course: 'economics',
    title: 'Keynes and effective demand',
    markdown:
      'Output is set by effective demand. In a slump, public spending raises employment through the multiplier. Written against the Treasury view during the Depression.',
    related: ['new-deal'],
  },
  {
    id: 'new-deal',
    course: 'history',
    title: 'The New Deal',
    markdown:
      'Roosevelt, 1933: relief, recovery, reform. Public spending on works to raise employment during the Great Depression. Later read as Keynes in practice.',
    related: ['keynes'],
  },
  {
    id: 'magna-carta',
    course: 'history',
    title: 'Magna Carta',
    markdown:
      'Runnymede, 1215. King John and the barons. Clause 39: no free man shall be imprisoned except by lawful judgment.',
    related: ['habeas'],
  },
  {
    id: 'habeas',
    course: 'law',
    title: 'Habeas corpus',
    markdown:
      'A court examines whether a person is lawfully imprisoned. Roots in clause 39 of Magna Carta; Habeas Corpus Act 1679.',
    related: ['magna-carta'],
  },
  {
    id: 'consideration',
    course: 'law',
    title: 'Consideration in contract',
    markdown:
      'Something of value given in exchange for a promise. Past consideration is no consideration. Example: Currie v Misa.',
    related: [],
  },
  {
    id: 'reading-week',
    course: 'economics',
    title: 'Reading list, week 3',
    markdown:
      'Chapter 4 before Friday. Bring an example of a model and an analysis of its assumptions. Ask about the essay.',
    related: [],
  },
  // French.
  {
    id: 'bloc-constitutionnalite',
    course: 'droit',
    title: 'Le bloc de constitutionnalité',
    markdown:
      'Décision du 16 juillet 1971, Liberté d’association : le Conseil constitutionnel reconnaît la valeur du préambule. Déclaration de 1789, préambule de 1946, Charte de l’environnement.',
    related: ['qpc'],
  },
  {
    id: 'qpc',
    course: 'droit',
    title: 'La QPC',
    markdown:
      'Question prioritaire de constitutionnalité, depuis 2010. Le Conseil constitutionnel contrôle une loi promulguée au regard du bloc de constitutionnalité.',
    related: ['bloc-constitutionnalite'],
  },
  {
    id: 'service-public',
    course: 'droit',
    title: 'Le service public',
    markdown:
      'Lois de Rolland : continuité, égalité, mutabilité. Arrêt Blanco, 1873. Distinction entre SPA et SPIC.',
    related: ['responsabilite'],
  },
  {
    id: 'responsabilite',
    course: 'droit',
    title: 'Responsabilité administrative',
    markdown:
      'Arrêt Blanco : la responsabilité de l’État pour les dommages causés par un service public relève du juge administratif. Faute et responsabilité sans faute.',
    related: ['service-public'],
  },

  // Held out.
  {
    id: 'fourier',
    course: 'maths',
    title: 'Fourier series',
    markdown:
      'A periodic function as a sum of sines and cosines. Coefficients by integrating against each harmonic. Gibbs phenomenon at a jump.',
    related: ['harmonics'],
    held: true,
  },
  {
    id: 'harmonics',
    course: 'music',
    title: 'Timbre and harmonics',
    markdown:
      'A periodic sound is a fundamental and its harmonics. Timbre is their relative strength: a Fourier decomposition of the wave.',
    related: ['fourier'],
    held: true,
  },
  {
    id: 'linear-maps',
    course: 'maths',
    title: 'Linear maps',
    markdown: 'Kernel and image. Rank–nullity theorem. The matrix of a map in two bases.',
    related: ['eigen'],
    held: true,
  },
  {
    id: 'eigen',
    course: 'maths',
    title: 'Eigenvalues',
    markdown:
      'An eigenvector of a linear map keeps its direction. The kernel of A − λI. Diagonalise a matrix in a basis of eigenvectors.',
    related: ['linear-maps'],
    held: true,
  },
  {
    id: 'milgram',
    course: 'psychology',
    title: 'Milgram’s obedience experiment',
    markdown:
      'Participants obeyed an authority ordering electric shocks. 65 % went to the end. Ethics: deception and distress.',
    related: ['research-ethics', 'arendt'],
    held: true,
  },
  {
    id: 'research-ethics',
    course: 'methods',
    title: 'Ethics of experiments',
    markdown:
      'Informed consent, right to withdraw, debriefing. Deception and distress must be justified: Milgram, Stanford prison.',
    related: ['milgram'],
    held: true,
  },
  {
    id: 'arendt',
    course: 'philosophy',
    title: 'Arendt and the banality of evil',
    markdown:
      'Eichmann in Jerusalem, 1963. Obedience to authority without thought. Often read beside Milgram.',
    related: ['milgram'],
    held: true,
  },
  {
    id: 'memory',
    course: 'psychology',
    title: 'Working memory',
    markdown:
      'Baddeley and Hitch: phonological loop, visuospatial sketchpad, central executive, episodic buffer. Span of seven items.',
    related: [],
    held: true,
  },
  {
    id: 'revolution',
    course: 'histoire',
    title: 'La nuit du 4 août 1789',
    markdown:
      'L’Assemblée abolit les privilèges et les droits féodaux. Prélude à la Déclaration des droits de l’homme et du citoyen.',
    related: ['cahiers'],
    held: true,
  },
  {
    id: 'cahiers',
    course: 'histoire',
    title: 'Les cahiers de doléances',
    markdown:
      'Printemps 1789 : le tiers état demande l’égalité devant l’impôt et la fin des privilèges et des droits féodaux.',
    related: ['revolution'],
    held: true,
  },
  {
    id: 'congres-vienne',
    course: 'histoire',
    title: 'Le congrès de Vienne',
    markdown:
      'Metternich, Talleyrand, 1815. Équilibre des puissances, légitimité dynastique, Sainte-Alliance.',
    related: [],
    held: true,
  },
];
