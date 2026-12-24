import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import { parsePriceForm, type ModelPricingInput, type PriceFormValues } from '@vault/client-core/models';

export { parsePriceForm, type ModelPricingInput, type PriceFormValues };

/** What the user chose for an unpriced model. */
export type PriceChoice =
  | { kind: 'priced'; pricing: ModelPricingInput }
  | { kind: 'unpriced' }
  | { kind: 'cancel' };

/**
 * Asks for a price before adding a model that has no list price (#273). Anthropic and
 * OpenAI list no prices, and a capped Curator budget refuses an unpriced model. Offers
 * the price form, "Add without a price", and Cancel; closing the window counts as Cancel.
 */
class PriceModal extends Modal {
  private settled = false;

  constructor(app: App, private readonly modelName: string, private readonly resolve: (choice: PriceChoice) => void) {
    super(app);
  }

  private finish(choice: PriceChoice): void {
    if (this.settled) return;
    this.settled = true;
    this.resolve(choice);
    this.close();
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl('h3', { text: `Price for ${this.modelName}` });
    contentEl.createEl('p', {
      text: 'This model has no list price. Enter its price in US dollars per million tokens, or '
        + "add it without one. Curator can't use a model without a price while it has a daily limit.",
    });
    const field = (label: string, placeholder: string): HTMLInputElement => {
      const row = contentEl.createDiv({ cls: 've-price-row' });
      row.createEl('label', { text: label });
      const input = row.createEl('input', { type: 'text', placeholder });
      input.inputMode = 'decimal';
      return input;
    };
    const input = field('Input', 'e.g. 3');
    const output = field('Output', 'e.g. 15');
    const cacheRead = field('Cache read (optional)', '');
    const cacheWrite = field('Cache write (optional)', '');
    const error = contentEl.createEl('p', { cls: 've-price-error' });
    const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
    const add = buttons.createEl('button', { text: 'Add with this price', cls: 'mod-cta' });
    add.addEventListener('click', () => {
      const parsed = parsePriceForm({ input: input.value, output: output.value, cacheRead: cacheRead.value, cacheWrite: cacheWrite.value });
      if (!parsed.ok) { error.setText(parsed.message); return; }
      this.finish({ kind: 'priced', pricing: parsed.pricing });
    });
    buttons.createEl('button', { text: 'Add without a price' })
      .addEventListener('click', () => this.finish({ kind: 'unpriced' }));
    buttons.createEl('button', { text: 'Cancel' })
      .addEventListener('click', () => this.finish({ kind: 'cancel' }));
    input.focus();
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.settled) { this.settled = true; this.resolve({ kind: 'cancel' }); }
  }
}

/** Open the price form for `modelName` and resolve with the user's choice. */
export function askModelPrice(app: App, modelName: string): Promise<PriceChoice> {
  return new Promise((resolve) => new PriceModal(app, modelName, resolve).open());
}
