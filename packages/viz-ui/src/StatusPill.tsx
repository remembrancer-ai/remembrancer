import type { CSSProperties } from 'react';
import { statusColorVar } from './viz-state.js';
import { useStatusScale } from './viz-client-context.js';

export function StatusPill({ value }: { value: string }) {
  return (
    <span className="spill" style={{ '--st': `var(${statusColorVar(value, useStatusScale())})` } as CSSProperties}>
      <span className="d" />{value}
    </span>
  );
}
