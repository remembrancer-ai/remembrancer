// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import { VizTable } from '../src/VizTable.js';
// rows with 2+ distinct statuses (would previously render the .fchips pill row)
const rows = [
  { id: 'a', title: 'A', fields: { status: 'open' } },
  { id: 'b', title: 'B', fields: { status: 'done' } },
];
test('table does not render the status quick-button row', () => {
  const { container } = render(
    <VizTable rows={rows as any} displayFields={['status']} groupField="status" />,
  );
  // the search box stays… (assert it's the actual input, not just any labeled node)
  expect((screen.getByLabelText('Filter rows') as HTMLElement).tagName).toBe('INPUT');
  // …but the status pill row is gone
  expect(container.querySelector('.fchips')).toBeNull();
});
test('a day in a cell stays on one line, and a sentence that starts with one does not (#1017)', () => {
  const dated = [{ id: 'a', title: 'A', fields: { due: '2026-12-28', met: '2026-12-28T09:30:00', about: '2026-12-28 is the day the shop opens again' } }];
  render(<VizTable rows={dated as any} displayFields={['due', 'met', 'about']} />);
  const days = [...document.querySelectorAll('.c-day')].map((one) => one.textContent);
  expect(days).toHaveLength(2);
  expect(days.join()).not.toContain('shop');
});
