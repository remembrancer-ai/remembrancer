import { describe, expect, it } from 'vitest';
import { ago, changeText, dayText, money } from '../src/lib/format.js';
import { href, placeOf } from '../src/lib/router.js';

describe('addresses', () => {
  it('round-trips names with slashes, spaces and question marks', () => {
    const address = href('wikis', 'What / why?', { page: 'a&b', empty: '' });
    expect(address).toBe('/app/wikis/What%20%2F%20why%3F?page=a%26b');
    const [path, search] = address.split('?') as [string, string];
    const place = placeOf(path, `?${search}`);
    expect(place.parts).toEqual(['wikis', 'What / why?']);
    expect(place.query.get('page')).toBe('a&b');
  });

  it('reads home and a malformed escape without failing', () => {
    expect(placeOf('/app', '').parts).toEqual([]);
    expect(placeOf('/app/note/%E0%A4%A', '').parts).toEqual(['note', '%E0%A4%A']);
  });
});

describe('format', () => {
  const now = new Date('2026-12-11T15:00:00').getTime();

  it('says how long ago, then the date', () => {
    expect(ago(now - 20_000, now)).toBe('just now');
    expect(ago(now - 4 * 60_000, now)).toBe('4 min ago');
    expect(ago(now - 3 * 3_600_000, now)).toBe('3 h ago');
    expect(ago(now - 30 * 3_600_000, now)).toBe('yesterday');
    expect(ago(now - 9 * 86_400_000, now)).toBe('Dec 2');
    expect(ago(null, now)).toBe('');
  });

  it('keeps a plain date on its day', () => {
    expect(dayText('2026-12-11', now)).toBe('Dec 11');
    expect(dayText('2025-01-02', now)).toBe('Jan 2, 2025');
    expect(dayText('after freeze', now)).toBe('after freeze');
  });

  it('writes money with digits where they matter', () => {
    expect([money(0), money(0.0042), money(12.345), money(null)]).toEqual(['$0.00', '$0.0042', '$12.35', '—']);
  });

  it('names a change without the tool in front', () => {
    expect(changeText("create-node: 'Weekly sync'", 'create-node')).toBe("Created: 'Weekly sync'");
    expect(changeText('something else', 'some-tool')).toBe('something else');
  });
});
