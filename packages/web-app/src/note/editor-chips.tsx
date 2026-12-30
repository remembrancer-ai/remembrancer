import { syntaxTree } from '@codemirror/language';
import type { Extension, Range } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { noteLinks } from '@vault/chat-ui/markdown';
import { isTask, TaskChip, TaskChipProvider } from '@vault/viz-ui';
import { chips } from '../lib/chips.js';
import { draw, undraw, type DrawHost } from './draw.js';
import { isLink, isWritten, redraw } from './marks.js';

/**
 * Links as chips while a node is written (#977), as the plugin draws them in Obsidian's editor: a link
 * to a task or to a node of any type the vault defines is replaced by its chip, except the one being
 * edited, which shows as it is written. The text itself is never changed by it.
 */
class LinkChip extends WidgetType {
  /** `goes`: the target with the heading the link names in it. */
  constructor(readonly target: string, readonly goes: string, readonly label: string, readonly host: DrawHost) { super(); }
  override eq(other: LinkChip): boolean { return other.goes === this.goes && other.label === this.label; }

  toDOM(view: EditorView): HTMLElement {
    const place = document.createElement('span');
    place.className = 'cm-chip';
    // The cursor stays where the owner writes: ticking a task or opening its menu doesn't move it.
    place.addEventListener('mousedown', (event) => event.preventDefault());
    // On release, and prevented, as for a link that is no chip: Linux pastes on a middle click.
    place.addEventListener('mouseup', (event) => {
      if (event.button !== 1) return;
      event.preventDefault();
      this.host.open(this.goes, true);
    });
    const open = (): void => this.host.open(this.goes);
    draw(place, view, this.host,
      <TaskChipProvider source={chips}>
        <TaskChip link={this.target} label={this.label} onOpen={open} fallback={<button type="button" className="wa-link" onClick={open}>{this.label}</button>} />
      </TaskChipProvider>,
    );
    return place;
  }

  override destroy(place: HTMLElement): void { undraw(place); }

  /** A chip's clicks are its own: the editor doesn't put the cursor in the link. */
  override ignoreEvent(): boolean { return true; }
}

/** Whether links to this node are chips: it is a task, or of a type the vault defines. */
export function isChip(target: string): boolean {
  const facts = chips.facts(target);
  return facts !== null && facts !== undefined && (isTask(facts, chips.vocabulary()) || facts.types.some((type) => chips.types().has(type)));
}

export function linkChips(host: DrawHost): Extension {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    private queued = false;
    private gone = false;
    private readonly stop: () => void;

    constructor(readonly view: EditorView) {
      this.decorations = this.build(view);
      this.stop = chips.subscribe(() => {
        if (this.queued) return;
        this.queued = true;
        // Outside whatever told the chips: the editor takes no change in the middle of one.
        queueMicrotask(() => {
          this.queued = false;
          if (!this.gone) view.dispatch({ effects: redraw.of(null) });
        });
      });
    }

    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || update.selectionSet || update.focusChanged || syntaxTree(update.state) !== syntaxTree(update.startState)
        || update.transactions.some((transaction) => transaction.effects.some((effect) => effect.is(redraw)))) this.decorations = this.build(update.view);
    }

    destroy(): void { this.gone = true; this.stop(); }

    private build(view: EditorView): DecorationSet {
      const { state } = view;
      const found: Array<Range<Decoration>> = [];
      for (const { from, to } of view.visibleRanges) {
        for (const link of noteLinks(state.sliceDoc(from, to), from)) {
          if (!isLink(state, link.from) || !isChip(link.target) || isWritten(view, link.from, link.to)) continue;
          found.push(Decoration.replace({ widget: new LinkChip(link.target, link.link, link.label, host) }).range(link.from, link.to));
        }
      }
      return Decoration.set(found, true);
    }
  }, { decorations: (plugin) => plugin.decorations });
}
