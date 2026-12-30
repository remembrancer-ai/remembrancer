import { createContext, useContext } from 'react';
import type { IconName } from './icon.js';

/** Something the host can do with a field itself, in every node, and not only in the view. */
export interface FieldAction { label: string; icon: IconName; run: () => void }

/** What a column's menu offers for its field. `renamed` is called once the field has another name, or was merged
 *  into another field: the view then shows that one in its place. It answers what to call once that was undone. */
export type FieldMenu = (field: string, renamed: (name: string) => () => void) => readonly FieldAction[];

const FieldMenuContext = createContext<FieldMenu | null>(null);

/** Given by a host that has dialogs for changing fields. Without it a column's menu only changes the view. */
export const FieldMenuProvider = FieldMenuContext.Provider;

export function useFieldMenu(): FieldMenu | null { return useContext(FieldMenuContext); }
