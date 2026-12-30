import { useEffect, useRef, useState } from 'react';

/**
 * A day to pick. Typing one passes through other days, so it counts once the reader stops, or leaves the box.
 * A year still being typed reads as one before 1000 (2, 20, 202), so nothing before `firstYear` counts.
 * With `clears`, the box can be emptied.
 */
export function DayBox({ value, onChange, clears = false, firstYear = '1000', ...rest }: { id?: string; 'aria-label'?: string; value: string; min?: string; max?: string; clears?: boolean; firstYear?: string; onChange: (day: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const settle = (): void => { if (text !== value) { if (text >= firstYear || (clears && text === '')) onChange(text); else setText(value); } };
  const latest = useRef(settle);
  latest.current = settle;
  useEffect(() => { const timer = setTimeout(() => latest.current(), 1200); return () => clearTimeout(timer); }, [text]);
  return <input className="wa-input" type="date" value={text} {...rest} onBlur={settle} onKeyDown={(event) => { if (event.key === 'Enter') settle(); }} onChange={(event) => setText(event.target.value)} />;
}
