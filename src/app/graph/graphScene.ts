/**
 * The graph as drawn: dot sizes, the course regions, labels and the canvas
 * pass. Pure functions of the scene and the camera, split from `GraphView`
 * (plan §6 item 6) so the component is the interaction and nothing else.
 */
import { type GraphIndex } from '@/lib/graph/selection';
import { type ContentBox, type View } from './usePanZoom';

/** Names drawn at most at once; past this a label is noise. */
const MAX_LABELS = 260;

/** The radius of an empty, unlinked note, in graph units. */
export const MIN_RADIUS = 6;

/**
 * How big a note's dot is.
 *
 * Two things, because a library with no links yet has only one of them: how
 * much the note says (its length — a long lecture is a bigger dot than a
 * two-line reminder) and how connected it is. Length saturates early, so one
 * very long note does not dwarf the rest.
 */
export function nodeRadius(degree: number, size: number): number {
  return MIN_RADIUS + Math.min(7, Math.sqrt(size) / 13) + 1.8 * Math.sqrt(degree);
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export function truncate(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

/** Same notes, same links, in the same order — so the same layout. */
export function sameStructure(a: GraphIndex, b: GraphIndex): boolean {
  return (
    a.count === b.count &&
    a.links.length === b.links.length &&
    a.nodes.every((node, position) => node.id === b.nodes[position]!.id) &&
    a.links.every((value, position) => value === b.links[position]) &&
    a.groups.every((value, position) => value === b.groups[position])
  );
}

export interface Palette {
  surface: string;
  /** The plate behind the name under the pointer. */
  raised: string;
  border: string;
  text: string;
  /** Ordinary labels. */
  label: string;
  /** Notes in no course, and the links between notes. */
  muted: string;
  accent: string;
  font: string;
}

export function readPalette(element: HTMLElement): Palette {
  const style = getComputedStyle(element);
  const token = (name: string, fallback: string) =>
    style.getPropertyValue(name).trim() || fallback;
  return {
    surface: token('--nb-inset-surface', '#f3f1ec'),
    raised: token('--nb-surface', '#ffffff'),
    border: token('--nb-control-border', '#ccc8c0'),
    text: token('--nb-text', '#20201e'),
    label: token('--nb-text-2', '#55534f'),
    muted: token('--nb-text-3', '#85817a'),
    accent: token('--nb-accent', '#9b5c2f'),
    font: style.fontFamily || 'sans-serif',
  };
}

/** A course as the graph draws it: a named, tinted patch its notes sit in. */
interface Region {
  name: string;
  /** Course colour, or empty for the notes in no course. */
  colour: string;
  members: number[];
}

export interface Scene {
  index: GraphIndex;
  x: Float32Array;
  y: Float32Array;
  /** Dot radius per node, in graph units. */
  radius: Float32Array;
  /** The smallest a dot is drawn, in screen pixels. */
  minDot: number;
  /** Course colour per node; empty for a note in no course. */
  colours: string[];
  regions: Region[];
  /** Node indices in the order labels are offered: most connected, then
   * longest. */
  byWeight: number[];
  title(node: number): string;
  /** "Physics I · 4 links" — the second line under a hovered name. */
  describe(node: number): string;
}

interface Emphasis {
  /** Nodes to keep at full strength; everything else recedes. Null for none. */
  lit: Set<number> | null;
  hovered: number | null;
  /** The note whose detail card is open. */
  selected: number | null;
  /** The note open in the editor — "you are here". */
  current: number | null;
  /** Links a model proposed and the student has not answered yet. */
  suggested: Uint32Array;
}

export interface Circle {
  x: number;
  y: number;
  r: number;
}

/**
 * A hex colour (`#rgb` or `#rrggbb`, which is what a course colour is) at
 * some transparency, for gradient stops — `globalAlpha` is one value per
 * fill. Anything else is `null`, and the caller falls back to `globalAlpha`.
 */
export function withAlpha(colour: string, alpha: number): string | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour.trim())?.[1];
  if (!hex) return null;
  const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join('') : hex;
  const [red, green, blue] = [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16));
  return `rgba(${red}, ${green}, ${blue}, ${Math.max(0, Math.min(1, alpha))})`;
}

/** Room between a region's outermost note and its edge. */
const REGION_PADDING = 30;
/** Room kept above a region for its name, in graph units at 100%. */
const REGION_TITLE_SPACE = 30;

/** The patch each course covers: the smallest circle about its notes' centre
 * that holds them all, with room to breathe. */
function regionCircles(scene: Scene): Circle[] {
  return scene.regions.map(({ members }) => {
    let cx = 0;
    let cy = 0;
    for (const node of members) {
      cx += scene.x[node]!;
      cy += scene.y[node]!;
    }
    cx /= members.length;
    cy /= members.length;
    let reach = 0;
    for (const node of members) {
      reach = Math.max(
        reach,
        Math.hypot(scene.x[node]! - cx, scene.y[node]! - cy) + scene.radius[node]!,
      );
    }
    return { x: cx, y: cy, r: reach + REGION_PADDING };
  });
}

/** What "fit" must show: every course's patch, and the name above it. */
export function sceneBounds(scene: Scene): ContentBox {
  const circles = regionCircles(scene);
  if (!circles.length) return { x: 0, y: 0, width: 1, height: 1 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const circle of circles) {
    minX = Math.min(minX, circle.x - circle.r);
    maxX = Math.max(maxX, circle.x + circle.r);
    minY = Math.min(minY, circle.y - circle.r - REGION_TITLE_SPACE);
    // A note's name hangs below it, past the edge of the patch.
    maxY = Math.max(maxY, circle.y + circle.r + 12);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** A name on at most two lines, the second ending in an ellipsis if cut. */
function wrapLabel(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const fits = (line: string) => context.measureText(line).width <= maxWidth;
  if (fits(text)) return [text];
  const lines = [''];
  let cut = false;
  for (const word of text.split(/\s+/)) {
    const current = lines[lines.length - 1]!;
    const joined = current ? `${current} ${word}` : word;
    if (!current || fits(joined)) lines[lines.length - 1] = joined;
    else if (lines.length < 2) lines.push(word);
    else {
      cut = true;
      break;
    }
  }
  // Shorten whatever still does not fit: a cut second line, or one word
  // longer than the line it sits on.
  return lines.map((line, row) => {
    let shown = cut && row === lines.length - 1 ? `${line}…` : line;
    while (shown.length > 2 && !fits(shown)) {
      shown = `${shown.slice(0, -2).trimEnd()}…`;
    }
    return shown;
  });
}

export function draw(
  canvas: HTMLCanvasElement,
  scene: Scene,
  view: View,
  palette: Palette,
  { lit, hovered, selected, current, suggested }: Emphasis,
): void {
  const context = canvas.getContext('2d');
  if (!context) return;
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.width / ratio;
  const height = canvas.height / ratio;
  const { index, x, y } = scene;
  const { k } = view;
  const dimmed = (node: number) => lit !== null && !lit.has(node);
  // The note whose links are drawn strong: the one under the pointer, or
  // failing that the one whose card is open.
  const focus = hovered ?? selected;
  const toScreen = (worldX: number, worldY: number) => ({
    x: worldX * k + view.x,
    y: worldY * k + view.y,
  });

  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  context.translate(view.x, view.y);
  context.scale(k, k);
  context.lineCap = 'round';

  // -- courses ---------------------------------------------------------------
  // Drawn first and faintly: a library with no links at all is still a
  // library in courses, and that is the structure it has to show.
  const circles = regionCircles(scene);
  scene.regions.forEach((region, position) => {
    const circle = circles[position]!;
    const colour = region.colour || palette.muted;
    context.beginPath();
    context.arc(circle.x, circle.y, circle.r, 0, Math.PI * 2);
    // Brightest where the notes are, fading to the rim: a patch of light the
    // notes sit in rather than a disc stamped on the stage.
    const strength = lit ? 0.35 : 1;
    const stops = [0.2, 0.1, 0.04].map((alpha) => withAlpha(colour, alpha * strength));
    if (stops.every((stop) => stop !== null)) {
      const glow = context.createRadialGradient(
        circle.x,
        circle.y,
        0,
        circle.x,
        circle.y,
        circle.r,
      );
      glow.addColorStop(0, stops[0]!);
      glow.addColorStop(0.7, stops[1]!);
      glow.addColorStop(1, stops[2]!);
      context.globalAlpha = 1;
      context.fillStyle = glow;
    } else {
      context.globalAlpha = 0.08 * strength;
      context.fillStyle = colour;
    }
    context.fill();
    context.globalAlpha = lit ? 0.1 : 0.22;
    context.lineWidth = 1 / k;
    context.strokeStyle = colour;
    // Notes in no course are a holding area, not a course: a dashed edge.
    if (!region.colour) context.setLineDash([5 / k, 5 / k]);
    context.stroke();
    context.setLineDash([]);
  });

  // -- links -----------------------------------------------------------------
  const strokeLinks = (links: Uint32Array, wanted: boolean | null) => {
    context.beginPath();
    for (let link = 0; link < links.length; link += 2) {
      const source = links[link]!;
      const target = links[link + 1]!;
      if (wanted !== null) {
        const touches = focus !== null && (source === focus || target === focus);
        if (touches !== wanted) continue;
      }
      context.moveTo(x[source]!, y[source]!);
      context.lineTo(x[target]!, y[target]!);
    }
    context.stroke();
  };

  // Links, then mentions, each in two passes when a note has the focus: the
  // ones that do not touch it recede, the ones that do are drawn over them.
  //
  // The link ink is the muted text colour at part strength rather than a
  // divider token: a divider is tuned to sit on a panel, and on the stage's
  // inset surface it all but disappears in the dark theme.
  // A pair close in meaning is a curve: not a link (straight), a mention
  // (dashed) or a model's proposal (dotted), and readable as "related, not
  // connected" without a key. Always bowed the same way for the same pair,
  // so the picture does not flicker between redraws.
  // Each curve runs from one note's course colour to the other's: a thread
  // between two courses, where a link is plain ink. One stroke per curve for
  // the gradient, which there are few enough of to afford.
  const strokeCurves = (links: Uint32Array, wanted: boolean | null) => {
    for (let link = 0; link < links.length; link += 2) {
      const source = links[link]!;
      const target = links[link + 1]!;
      if (wanted !== null) {
        const touches = focus !== null && (source === focus || target === focus);
        if (touches !== wanted) continue;
      }
      const [ax, ay, bx, by] = [x[source]!, y[source]!, x[target]!, y[target]!];
      // A gentle bend, capped: across the whole map a proportional bow
      // would sweep through every course in between.
      const length = Math.hypot(bx - ax, by - ay) || 1;
      const bend = Math.min(length * 0.18, 48) / length;
      const from = scene.colours[source] || palette.label;
      const to = scene.colours[target] || palette.label;
      const thread = context.createLinearGradient(ax, ay, bx, by);
      thread.addColorStop(0, from);
      thread.addColorStop(1, to);
      context.strokeStyle = thread;
      context.beginPath();
      context.moveTo(ax, ay);
      context.quadraticCurveTo(
        (ax + bx) / 2 - (by - ay) * bend,
        (ay + by) / 2 + (bx - ax) * bend,
        bx,
        by,
      );
      context.stroke();
    }
  };

  context.lineWidth = 1.4 / k;
  context.strokeStyle = palette.muted;
  context.globalAlpha = lit ? 0.14 : 0.55;
  strokeLinks(index.links, focus === null ? null : false);
  if (index.meaningLinks.length) {
    context.lineWidth = 1.6 / k;
    context.globalAlpha = lit ? 0.12 : 0.5;
    strokeCurves(index.meaningLinks, focus === null ? null : false);
  }
  if (index.mentionLinks.length) {
    context.setLineDash([4 / k, 6 / k]);
    context.strokeStyle = palette.accent;
    context.globalAlpha = lit ? 0.18 : 0.8;
    strokeLinks(index.mentionLinks, focus === null ? null : false);
    context.setLineDash([]);
  }
  if (suggested.length) {
    // Dotted, not dashed: a mention is a fact about the text, a suggestion is
    // an opinion, and the two must not be mistaken for each other.
    context.setLineDash([0.5 / k, 7 / k]);
    context.lineWidth = 3 / k;
    context.strokeStyle = palette.accent;
    context.globalAlpha = 0.95;
    strokeLinks(suggested, null);
    context.setLineDash([]);
  }
  if (focus !== null) {
    context.globalAlpha = 0.95;
    context.lineWidth = 2.2 / k;
    strokeCurves(index.meaningLinks, true);
    context.globalAlpha = 0.9;
    context.lineWidth = 2 / k;
    context.strokeStyle = palette.label;
    strokeLinks(index.links, true);
    context.setLineDash([4 / k, 6 / k]);
    context.strokeStyle = palette.accent;
    context.globalAlpha = 1;
    strokeLinks(index.mentionLinks, true);
    context.setLineDash([]);
  }

  // -- notes -----------------------------------------------------------------
  // Never smaller than this on screen, however far out the view is. A small
  // library is all the way out when it is merely fitted to the window, and
  // its dots are the whole picture: they get a floor a thumb could land on.
  const floor = scene.minDot / k;
  // The floor is for the smallest note; a longer one keeps its lead over it,
  // so size still says something when every dot is on the floor.
  const radiusOf = (node: number) =>
    Math.max(scene.radius[node]!, (floor * scene.radius[node]!) / MIN_RADIUS);
  // A hairline of the surface colour around each dot, so two that touch read
  // as two. Skipped once the dots are too small for it to be anything but mud.
  const outlined = Math.max(MIN_RADIUS * k, scene.minDot) >= 2.5;
  context.lineWidth = 1.6 / k;
  context.strokeStyle = palette.surface;
  for (let node = 0; node < index.count; node += 1) {
    context.globalAlpha = dimmed(node) ? 0.3 : 1;
    context.fillStyle = scene.colours[node] || palette.muted;
    context.beginPath();
    context.arc(x[node]!, y[node]!, radiusOf(node), 0, Math.PI * 2);
    context.fill();
    if (outlined) context.stroke();
  }
  const ring = (node: number, colour: string, gap: number) => {
    context.globalAlpha = 1;
    context.lineWidth = 2.2 / k;
    context.strokeStyle = colour;
    context.beginPath();
    context.arc(x[node]!, y[node]!, radiusOf(node) + gap / k, 0, Math.PI * 2);
    context.stroke();
  };
  // The selected note glows in its own colour, so it is found at a glance
  // even where its course is a crowd.
  if (selected !== null) {
    context.save();
    context.globalAlpha = 1;
    context.shadowColor = scene.colours[selected] || palette.accent;
    context.shadowBlur = 18;
    context.fillStyle = scene.colours[selected] || palette.muted;
    context.beginPath();
    context.arc(x[selected]!, y[selected]!, radiusOf(selected), 0, Math.PI * 2);
    context.fill();
    context.restore();
  }
  // Three rings that can land on one note, so each sits a little further out:
  // open in the editor, selected, under the pointer.
  if (current !== null) ring(current, palette.accent, 3.5);
  if (selected !== null) ring(selected, palette.text, selected === current ? 7.5 : 3.5);
  if (hovered !== null && hovered !== selected) {
    ring(hovered, palette.label, hovered === current ? 7.5 : 3.5);
  }

  // -- words, in screen space so they stay one size at any zoom --------------
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.textBaseline = 'middle';
  context.lineJoin = 'round';
  const placed: { left: number; right: number; top: number; bottom: number }[] = [];
  let names = 0;
  /** A note is named once, however many reasons there are to name it. */
  const named = new Set<number>();
  const collides = (box: (typeof placed)[number]) =>
    placed.some(
      (other) =>
        box.left < other.right + 6 &&
        box.right > other.left - 6 &&
        box.top < other.bottom + 2 &&
        box.bottom > other.top - 2,
    );

  // The dots themselves are obstacles: a name printed across a neighbour's
  // dot hides the note it was meant to help find. Only while there are few
  // enough for it to matter and to be cheap.
  if (index.count <= 400) {
    for (let node = 0; node < index.count; node += 1) {
      const at = toScreen(x[node]!, y[node]!);
      if (at.x < -20 || at.x > width + 20 || at.y < -20 || at.y > height + 20) continue;
      const reach = radiusOf(node) * k;
      placed.push({
        left: at.x - reach,
        right: at.x + reach,
        top: at.y - reach,
        bottom: at.y + reach,
      });
    }
  }

  // Course names first: they are the map's legend, written on the map, and
  // every note's name gives way to them.
  //
  // A name goes where it covers neither another course's patch nor another
  // course's name: above its own patch, else below it, else at one of its
  // upper corners. Where nothing is free it takes the spot it overlaps least —
  // a course is never left unnamed. The largest courses choose first.
  const regionFont = `600 14px ${palette.font}`;
  context.font = regionFont;
  const onScreen = circles.map((circle) => {
    const centre = toScreen(circle.x, circle.y);
    return { x: centre.x, y: centre.y, r: circle.r * k };
  });
  type Box = (typeof placed)[number];
  const titles: Box[] = [];
  /** How much of `box` lies over other patches and names, in square pixels. */
  const overlap = (box: Box, own: number) => {
    let total = 0;
    onScreen.forEach((circle, position) => {
      if (position === own) return;
      // Box against circle: the overlap of the box with the circle's square,
      // weighted down by how far the nearest point is inside the circle.
      const nearX = Math.max(box.left, Math.min(circle.x, box.right));
      const nearY = Math.max(box.top, Math.min(circle.y, box.bottom));
      const depth = circle.r - Math.hypot(nearX - circle.x, nearY - circle.y);
      if (depth > 0) total += depth * (box.bottom - box.top);
    });
    for (const other of titles) {
      const width = Math.min(box.right, other.right) - Math.max(box.left, other.left);
      const tall = Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top);
      if (width > -8 && tall > -2) total += (width + 8) * (tall + 2) * 4;
    }
    return total;
  };
  const order = scene.regions
    .map((_, position) => position)
    .sort(
      (a, b) =>
        scene.regions[b]!.members.length - scene.regions[a]!.members.length || a - b,
    );
  for (const position of order) {
    const region = scene.regions[position]!;
    const circle = onScreen[position]!;
    const text = `${truncate(region.name, 34)}  ·  ${region.members.length}`;
    const textWidth = context.measureText(text).width;
    const full = textWidth + 16;
    const lean = circle.r * 0.62;
    const spots = [
      { x: circle.x, y: circle.y - circle.r - 15 },
      { x: circle.x, y: circle.y + circle.r + 15 },
      { x: circle.x - lean, y: circle.y - circle.r * 0.82 - 15 },
      { x: circle.x + lean, y: circle.y - circle.r * 0.82 - 15 },
    ].map((spot) => {
      const box = {
        left: spot.x - full / 2,
        right: spot.x + full / 2,
        top: spot.y - 9,
        bottom: spot.y + 9,
      };
      return { ...spot, box, cost: overlap(box, position) };
    });
    const spot =
      spots.find((candidate) => candidate.cost === 0) ??
      spots.reduce((best, candidate) => (candidate.cost < best.cost ? candidate : best));
    if (spot.y < -10 || spot.y > height + 10) continue;
    titles.push(spot.box);
    placed.push(spot.box);
    // Text starts after the colour dot, so the pair is centred as one.
    const textX = spot.x + 8;
    context.globalAlpha = lit ? 0.45 : 1;
    context.textAlign = 'center';
    context.lineWidth = 4;
    context.strokeStyle = palette.surface;
    context.strokeText(text, textX, spot.y);
    context.fillStyle = palette.label;
    context.fillText(text, textX, spot.y);
    // The course's colour beside its name, as in the sidebar.
    context.fillStyle = region.colour || palette.muted;
    context.beginPath();
    context.arc(textX - textWidth / 2 - 9, spot.y, 3.5, 0, Math.PI * 2);
    context.fill();
  }

  const labelFont = `500 13px ${palette.font}`;
  const strongFont = `600 13px ${palette.font}`;
  const LINE = 16;
  const MAX_LABEL_WIDTH = 184;

  // `strong` is the ink; `forced` skips the overlap test. A name sits under
  // its note, centred — where it reads as belonging to the dot and leaves the
  // sides free for neighbours — and tries above, then beside, before giving up.
  const label = (node: number, strong: boolean, forced = false) => {
    if (names >= MAX_LABELS || named.has(node)) return;
    const at = toScreen(x[node]!, y[node]!);
    if (at.x < -90 || at.x > width + 90 || at.y < -40 || at.y > height + 40) return;
    context.font = strong ? strongFont : labelFont;
    const lines = wrapLabel(context, scene.title(node), MAX_LABEL_WIDTH);
    const textWidth = Math.max(...lines.map((line) => context.measureText(line).width));
    const textHeight = lines.length * LINE;
    const ringed = node === selected || node === current ? 6 : 0;
    const reach = radiusOf(node) * k + 8 + ringed;
    const options = [
      { left: at.x - textWidth / 2, top: at.y + reach, align: 'center' as const },
      {
        left: at.x - textWidth / 2,
        top: at.y - reach - textHeight,
        align: 'center' as const,
      },
      { left: at.x + reach + 2, top: at.y - textHeight / 2, align: 'left' as const },
      {
        left: at.x - reach - 2 - textWidth,
        top: at.y - textHeight / 2,
        align: 'right' as const,
      },
    ];
    const spot =
      options.find(
        (option) =>
          !collides({
            left: option.left,
            right: option.left + textWidth,
            top: option.top,
            bottom: option.top + textHeight,
          }),
      ) ?? (forced ? options[0]! : null);
    // A name that would sit on another is dropped rather than overprinted —
    // the weightier note asked first.
    if (!spot) return;
    placed.push({
      left: spot.left,
      right: spot.left + textWidth,
      top: spot.top,
      bottom: spot.top + textHeight,
    });
    names += 1;
    named.add(node);
    context.globalAlpha = dimmed(node) ? 0.32 : 1;
    context.textAlign = spot.align;
    const anchor =
      spot.align === 'center'
        ? spot.left + textWidth / 2
        : spot.align === 'left'
          ? spot.left
          : spot.left + textWidth;
    lines.forEach((line, row) => {
      const baseline = spot.top + LINE / 2 + row * LINE;
      // A halo of the surface colour, so a name stays legible over a line.
      context.lineWidth = 4;
      context.strokeStyle = palette.surface;
      context.strokeText(line, anchor, baseline);
      context.fillStyle = strong ? palette.text : palette.label;
      context.fillText(line, anchor, baseline);
    });
  };

  // The note under the pointer gets a plate of its own, with a second line
  // saying where it lives and how connected it is. It is reserved first, so
  // every other name gives way to it, and painted last, so nothing covers it.
  let plate: (() => void) | null = null;
  if (hovered !== null) {
    const at = toScreen(x[hovered]!, y[hovered]!);
    const title = truncate(scene.title(hovered), 56);
    const meta = scene.describe(hovered);
    const metaFont = `400 11.5px ${palette.font}`;
    const titleFont = `600 13.5px ${palette.font}`;
    context.font = titleFont;
    const titleWidth = context.measureText(title).width;
    context.font = metaFont;
    const metaWidth = context.measureText(meta).width;
    const plateWidth = Math.max(titleWidth, metaWidth) + 24;
    const plateHeight = 48;
    const offset = radiusOf(hovered) * k + 12;
    // To the right of the note, unless that would run off the window.
    const left =
      at.x + offset + plateWidth > width - 8 ? at.x - offset - plateWidth : at.x + offset;
    const top = Math.min(Math.max(at.y - plateHeight / 2, 8), height - plateHeight - 8);
    placed.push({ left, right: left + plateWidth, top, bottom: top + plateHeight });
    plate = () => {
      context.globalAlpha = 1;
      context.textAlign = 'left';
      context.shadowColor = 'rgba(0, 0, 0, 0.2)';
      context.shadowBlur = 14;
      context.shadowOffsetY = 4;
      context.fillStyle = palette.raised;
      context.beginPath();
      context.roundRect(left, top, plateWidth, plateHeight, 9);
      context.fill();
      context.shadowColor = 'transparent';
      context.shadowBlur = 0;
      context.shadowOffsetY = 0;
      context.lineWidth = 1;
      context.strokeStyle = palette.border;
      context.stroke();
      context.font = titleFont;
      context.fillStyle = palette.text;
      context.fillText(title, left + 12, top + 17);
      context.font = metaFont;
      context.fillStyle = palette.muted;
      context.fillText(meta, left + 12, top + 34);
    };
  }
  if (selected !== null && selected !== hovered) label(selected, true, true);
  if (focus !== null) {
    for (const neighbour of index.neighbours[focus]!) {
      if (neighbour !== hovered) label(neighbour, true);
    }
  }
  for (let link = 0; link < suggested.length; link += 1) {
    const node = suggested[link]!;
    if (node !== hovered && node !== selected) label(node, true);
  }
  if (current !== null && current !== hovered && current !== selected) {
    label(current, true, focus === null);
  }
  if (lit && lit.size <= 40) {
    for (const node of lit) if (node !== hovered) label(node, true);
  }
  for (const node of scene.byWeight) {
    // A name is offered once its dot is big enough on screen to be worth
    // naming; a well-connected note earns one from further out.
    const visible =
      index.count <= 60 || scene.radius[node]! * k >= 4 || index.degree[node]! >= 3;
    // With a note in focus, a receded note keeps its dot and loses its name:
    // forty grey names around three bright ones is noise, not context.
    if (visible && !dimmed(node) && node !== hovered && node !== selected) {
      label(node, false);
    }
  }
  plate?.();
  context.globalAlpha = 1;
  context.textAlign = 'left';
}
