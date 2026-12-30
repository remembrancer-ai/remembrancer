import mermaid from 'mermaid';

/** Diagrams, drawn by Mermaid as in Obsidian. Loaded when a text first has one. */

export interface Drawing { svg: string; /** What the ids in it start with, to be another one each time it is shown. */ id: string }

const KEPT = 60;
/** The last ones drawn, so that one comes back at once when the cursor leaves its text. */
const kept = new Map<string, Drawing>();
const keyOf = (text: string, dark: boolean, width: number): string => `${dark} ${width}\n${text}`;
export const keptDrawing = (text: string, dark: boolean, width: number): Drawing | null => kept.get(keyOf(text, dark, width)) ?? null;
let made = 0;
/** So that no text in a diagram can be taken for its id, which is changed wherever it stands. */
const run = Math.random().toString(36).slice(2, 10);
/** The one it was last set for: Mermaid has a single setting for the page. */
let look = '';

/** Twelve, as many as Mermaid has places for; those next to each other are far apart. */
const HUES = ['#4f5bd5', '#2f9e6e', '#d08a1d', '#c2478f', '#2b8fc0', '#c4503c', '#7a9a2e', '#8a55c9', '#1f9c97', '#b06a3a', '#5f7fae', '#a3485f'];

/** The app's own colors, as they are in the theme now on. Mermaid reckons with them, so it gets each as its numbers. */
function colors(): (color: string) => string {
  const probe = document.createElement('span'), dot = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  return (wanted) => {
    probe.style.color = wanted.startsWith('--') ? `var(${wanted})` : wanted;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    if (!dot) return '#888888';
    dot.clearRect(0, 0, 1, 1);
    dot.fillStyle = color;
    dot.fillRect(0, 0, 1, 1);
    return `#${[...dot.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
  };
}

function setLook(dark: boolean): void {
  if (look === String(dark)) return;
  look = String(dark);
  const of = colors(), text = of('--text'), dim = of('--text-dim'), line = of('--border-strong'), soft = of('--panel-2'), back = of('--bg'), danger = of('--danger');
  /** A bar one can read the text's color on. */
  const tint = (name: string): string => of(`color-mix(in srgb, var(${name}) 28%, var(--bg))`);
  // Where the color alone tells the parts apart: the slices of a pie, the branches of a mindmap.
  const parts = Object.fromEntries(HUES.flatMap((hue, i) => {
    const color = of(`color-mix(in srgb, ${hue} ${dark ? 45 : 38}%, var(--bg))`);
    return [[`pie${i + 1}`, color], [`cScale${i}`, color], [`cScaleLabel${i}`, text], [`cScalePeer${i}`, color], [`cScaleInv${i}`, line]];
  }));
  mermaid.initialize({
    // Strict: nothing in a diagram runs, and HTML in its labels is text.
    startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: 'base',
    fontFamily: getComputedStyle(document.body).fontFamily,
    themeVariables: {
      darkMode: dark, background: back, fontSize: '14px', dropShadow: 'none', textColor: text, titleColor: text, lineColor: dim,
      primaryColor: soft, primaryTextColor: text, primaryBorderColor: line, secondaryColor: soft, tertiaryColor: soft, edgeLabelBackground: back,
      noteBkgColor: soft, noteTextColor: text, noteBorderColor: line,
      gridColor: of('--border'), sectionBkgColor: soft, altSectionBkgColor: back, sectionBkgColor2: soft, todayLineColor: danger,
      taskBkgColor: soft, taskBorderColor: dim, activeTaskBkgColor: tint('--accent'), activeTaskBorderColor: of('--accent'), doneTaskBkgColor: line, doneTaskBorderColor: line, critBkgColor: tint('--danger'), critBorderColor: danger,
      ...parts, git0: line, gitBranchLabel0: text, pieStrokeColor: back, pieOuterStrokeColor: line, pieStrokeWidth: '1px', pieOuterStrokeWidth: '1px', pieOpacity: '1',
      taskTextColor: text, taskTextDarkColor: text, taskTextOutsideColor: text, taskTextLightColor: text,
    },
    // Its own default, elk, is left out of the build (build.mjs).
    layout: 'dagre', state: { layout: 'dagre' },
    gantt: { fontSize: 12, sectionFontSize: 12, barHeight: 22 },
  });
}

/** One after the other: each is drawn with the look that is set, in a place as wide as it will have. */
let last: Promise<unknown> = Promise.resolve();
/** A diagram as SVG. Fails with what is wrong in its text. */
export function drawDiagram(text: string, dark: boolean, width: number): Promise<Drawing> {
  const next = last.then(async () => {
    const was = keptDrawing(text, dark, width);
    if (was) return was;
    setLook(dark);
    const id = `diagram-${run}-${++made}`, place = document.createElement('div');
    // Mermaid measures its letters, so the place has to be in the page.
    place.style.cssText = `position:absolute;left:-10000px;top:0;width:${width}px;visibility:hidden`;
    document.body.append(place);
    try {
      const drawing = { svg: (await mermaid.render(id, text, place)).svg, id };
      kept.set(keyOf(text, dark, width), drawing);
      if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
      return drawing;
    } finally { place.remove(); }
  });
  last = next.catch(() => {});
  return next;
}
