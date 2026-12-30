import type { DemoLibrary } from './types';

const midterm = { namespace: 'exam', name: 'Midterm' } as const;
const topic = (name: string) => ({ namespace: 'topic', name }) as const;

export const demoLibrary: DemoLibrary = {
  courses: {
    physics: { name: 'Physics: waves', icon: '🌊', color: '#3478c7' },
    economics: { name: 'Economics', icon: '📈', color: '#4b7c58' },
    history: { name: 'Modern history', icon: '🏛️', color: '#7d5aa8' },
  },
  notes: [
    {
      id: 'demo-start',
      course: null,
      title: 'Start here',
      daysAgo: 0,
      pinned: true,
      markdown: `This is a student's library part-way through a term: three courses, a dozen notes, a few tasks. Change anything you like.

> [!info] Nothing here is saved. Reloading the page starts over.

## Try these

- [ ] Press / on an empty line to insert a block.
- [ ] Type [[ to link to another note.
- [ ] Press ⌘K (Ctrl K) and search for “damping”.
- [ ] Open the Graph in the sidebar to see how the notes connect.
- [ ] Open Tasks to see what is due this week.
- [ ] Right-click a note to export it to Word, HTML or Markdown.

A good place to begin is [[Damped oscillations|demo-damped]].

## Only in the Mac app

Recording and transcribing lectures, flashcards, syntheses, questions about your notes, PDF and Word import, backups, and a library that stays on your disk.`,
    },
    {
      id: 'demo-harmonic',
      course: 'physics',
      section: 'Oscillations',
      title: 'Simple harmonic motion',
      daysAgo: 16,
      tags: [topic('Oscillations'), midterm],
      markdown: `A system oscillates harmonically when the restoring force is proportional to the displacement.

$$
m\\ddot{x} = -kx
$$

The solution is $x(t) = A\\cos(\\omega_0 t + \\varphi)$, with $\\omega_0 = \\sqrt{k/m}$.

## What to remember

- The period does ==not depend on the amplitude==.
- Energy moves between kinetic and potential, and the total is constant.
- A pendulum is only harmonic for small angles.

Real systems lose energy: see [[Damped oscillations|demo-damped]].`,
    },
    {
      id: 'demo-damped',
      course: 'physics',
      section: 'Oscillations',
      title: 'Damped oscillations',
      daysAgo: 2,
      tags: [topic('Oscillations'), midterm],
      markdown: `Friction takes energy out of the system on every cycle. Starting from [[Simple harmonic motion|demo-harmonic]], add a force proportional to the velocity.

$$
\\ddot{x} + 2\\gamma\\dot{x} + \\omega_0^2 x = 0
$$

## The three regimes

| Regime | Condition | Behaviour |
| --- | --- | --- |
| Underdamped | $\\gamma < \\omega_0$ | Oscillates while the amplitude decays |
| Critical | $\\gamma = \\omega_0$ | Fastest return, no overshoot |
| Overdamped | $\\gamma > \\omega_0$ | Slow return, no oscillation |

> [!important] On the exam: be able to name the regime from a graph.

A car's suspension is tuned close to **critical damping**. With a driving force added, damping also limits [[Resonance|demo-resonance]].`,
      map: {
        title: 'Damping regimes',
        root: 'Damping',
        branches: ['Underdamped', 'Critical', 'Overdamped'],
      },
    },
    {
      id: 'demo-resonance',
      course: 'physics',
      section: 'Oscillations',
      title: 'Resonance',
      daysAgo: 1,
      tags: [topic('Oscillations')],
      markdown: `Drive an oscillator near its natural frequency and the amplitude grows until losses balance the energy put in.

- Little damping: a tall, narrow peak.
- Strong damping: a low, wide one.

The quality factor is $Q = \\omega_0 / 2\\gamma$.

> [!warn] The Tacoma Narrows bridge is often given as an example of resonance. It was mainly aeroelastic flutter, so avoid it in an essay.

The formulas come from [[Damped oscillations|demo-damped]]. The same idea explains [[Standing waves|demo-standing]].`,
    },
    {
      id: 'demo-standing',
      course: 'physics',
      section: 'Waves',
      title: 'Standing waves',
      daysAgo: 5,
      tags: [topic('Waves')],
      markdown: `Two identical waves travelling in opposite directions add up to a pattern that does not move.

On a string of length $L$ fixed at both ends:

$$
f_n = \\frac{n v}{2L}
$$

- **Nodes** never move.
- **Antinodes** move the most.

A guitar string is a set of these modes, each one a case of [[Resonance|demo-resonance]].`,
    },
    {
      id: 'demo-lab',
      course: 'physics',
      section: 'Waves',
      title: 'Lab 3: a damped pendulum',
      daysAgo: 4,
      tags: [topic('Lab')],
      markdown: `**Aim:** measure $\\gamma$ for a pendulum swinging in air, then in water.

1. Release from 10° and film 20 swings.
2. Read the amplitude every second swing.
3. Plot $\\ln A$ against time. The slope is $-\\gamma$.

## Results

| Medium | Slope (1/s) | Regime |
| --- | --- | --- |
| Air | -0.012 | Underdamped |
| Water | -0.31 | Underdamped |

- [x] Plot both series
- [ ] Add error bars
- [ ] Compare with the theory in Damped oscillations

That last line names a note without linking to it. Open that note, then its Links tab, to connect the two.`,
    },
    {
      id: 'demo-elasticity',
      course: 'economics',
      section: 'Markets',
      title: 'Price elasticity of demand',
      daysAgo: 9,
      tags: [topic('Markets'), midterm],
      markdown: `How strongly the quantity demanded reacts to a change in price.

$$
E_d = \\frac{\\%\\Delta Q}{\\%\\Delta P}
$$

- $|E_d| > 1$: elastic. Raising the price lowers revenue.
- $|E_d| < 1$: inelastic. Raising the price increases revenue.

Demand is less elastic when there are few substitutes, or little time to adapt. It decides who really pays a tax: [[Tax incidence|demo-tax]].`,
    },
    {
      id: 'demo-tax',
      course: 'economics',
      section: 'Markets',
      title: 'Tax incidence',
      daysAgo: 7,
      tags: [topic('Markets')],
      markdown: `The side of the market that pays the tax to the state is not always the side that bears it.

> [!important] The burden falls mostly on the ==less elastic== side.

Example: a tax on cigarettes is paid by the shop and borne mostly by smokers. See [[Price elasticity of demand|demo-elasticity]].`,
    },
    {
      id: 'demo-inflation',
      course: 'economics',
      section: 'Macro',
      title: 'Inflation and interest rates',
      daysAgo: 3,
      tags: [topic('Macro')],
      markdown: `A central bank raises its rate to slow spending and bring inflation down.

The real rate is roughly $r = i - \\pi$: the nominal rate minus inflation.

1. The policy rate goes up.
2. Loans cost more, so households and firms borrow less.
3. Demand slows, and prices follow with a lag.

For what happens when money loses its value entirely, see [[Weimar hyperinflation, 1923|demo-weimar]].`,
    },
    {
      id: 'demo-versailles',
      course: 'history',
      section: 'Interwar Europe',
      title: 'The Treaty of Versailles',
      daysAgo: 12,
      tags: [topic('Interwar')],
      markdown: `Signed on 28 June 1919.

- Germany loses territory and its colonies.
- Its army is limited to 100,000 men.
- Article 231 makes it responsible for the damage, which is the legal basis for reparations.

The economist J. M. Keynes attacked the terms the same year in *The Economic Consequences of the Peace*.

Next: [[Weimar hyperinflation, 1923|demo-weimar]].`,
    },
    {
      id: 'demo-weimar',
      course: 'history',
      section: 'Interwar Europe',
      title: 'Weimar hyperinflation, 1923',
      daysAgo: 6,
      tags: [topic('Interwar'), midterm],
      markdown: `In January 1923 French and Belgian troops occupy the Ruhr after missed reparation deliveries. The government pays striking workers with newly printed money.

> [!info] By November 1923 one US dollar was worth about 4.2 trillion marks.

The Rentenmark, introduced that November, ends the crisis. Savings in marks are wiped out, while debtors come out ahead.

**Essay angle:** how far was this a result of [[The Treaty of Versailles|demo-versailles]], and how far a policy choice? The mechanism is in [[Inflation and interest rates|demo-inflation]].`,
    },
    {
      id: 'demo-quick',
      course: null,
      title: 'Questions for office hours',
      daysAgo: 0,
      markdown: `- Does the exam cover standing waves in pipes, or strings only?
- Is a one-page formula sheet allowed?`,
    },
  ],
  tasks: [
    {
      title: 'Finish the Lab 3 report',
      course: 'physics',
      dueIn: 1,
      priority: 'high',
      notes: ['demo-lab'],
    },
    {
      title: 'Problem set 4',
      course: 'physics',
      dueIn: 3,
      weekly: true,
      notes: ['demo-damped', 'demo-resonance'],
    },
    {
      title: 'Outline the Weimar essay',
      course: 'history',
      dueIn: 6,
      priority: 'medium',
      notes: ['demo-weimar', 'demo-versailles'],
    },
    {
      title: 'Read the chapter on monetary policy',
      course: 'economics',
      dueIn: 2,
      notes: ['demo-inflation'],
    },
    { title: 'Return library books', course: 'history', dueIn: -1, done: true },
  ],
};
