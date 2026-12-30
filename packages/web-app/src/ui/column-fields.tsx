import { lazy, Suspense, useCallback, useState, type ReactNode } from 'react';
import { FieldMenuProvider, type FieldMenu } from '@vault/viz-ui';
import type { ColumnFieldAsk } from '../schema/column-field.js';
import { usedFor } from '../schema/used-for.js';

const ColumnField = lazy(() => import('../schema/column-field.js'));

/** Lets a column's menu, in any view of the app, rename its field or merge it into another. */
export function ColumnFields({ children }: { children: ReactNode }) {
  const [ask, setAsk] = useState<ColumnFieldAsk | null>(null);
  const menu = useCallback<FieldMenu>((field, renamed) => (usedFor(field) !== null ? [] : [
    { label: 'Rename the field…', icon: 'b-pencil', run: () => setAsk({ what: 'rename', field, renamed }) },
    { label: 'Merge it into another field…', icon: 'b-merge', run: () => setAsk({ what: 'merge', field, renamed }) },
  ]), []);
  return <FieldMenuProvider value={menu}>{children}{ask && <Suspense><ColumnField ask={ask} onClose={() => setAsk(null)} /></Suspense>}</FieldMenuProvider>;
}
