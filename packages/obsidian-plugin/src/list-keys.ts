import { Scope, type App } from 'obsidian';
import { holdKeysWhileListOpen } from '@vault/chat-ui/select';

/**
 * While a list of choices is open, its keys are its own (#1017). Obsidian hears a key before the page does,
 * so Escape would close the list and the dialog it stands in. A scope with nothing in it, in front of the
 * dialog's, lets every key through to the list.
 */
export function giveOpenListsTheirKeys(app: App): void {
  holdKeysWhileListOpen(() => {
    const scope = new Scope();
    app.keymap.pushScope(scope);
    return () => app.keymap.popScope(scope);
  });
}
