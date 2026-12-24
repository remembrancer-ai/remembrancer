import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file: string): string => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;
const mix = (a: Rgb, b: Rgb, share: number): Rgb => a.map((value, i) => value * share + b[i]! * (1 - share)) as Rgb;
const light = (color: Rgb): number => color.map((value) => value / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: Rgb, b: Rgb): number => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);

describe('status labels', () => {
  const rule = /\.spill \{[^}]*\}/.exec(read('styles.css'))![0];
  const share = (property: string): number => Number(new RegExp(`[^-]${property}: color-mix\\(in srgb, var\\(--st\\) (\\d+)%`).exec(rule)![1]) / 100;
  const tokens = read('tokens.css');
  const [first, dark] = [tokens.slice(0, tokens.indexOf(':root[data-theme="dark"]')), tokens.slice(tokens.indexOf(':root[data-theme="dark"]'))];
  const value = (block: string, name: string): Rgb => rgb(new RegExp(`--${name}: (#[0-9a-f]{6})`).exec(block)![1]!);

  it.each([['light', first], ['dark', dark]])('can be read in the %s theme', (_theme, block) => {
    for (const status of ['st-todo', 'st-progress', 'st-blocked', 'st-done']) {
      const color = value(first, status);
      const text = mix(color, value(block, 'text'), share('color'));
      expect(contrast(text, mix(color, value(block, 'bg'), share('background')))).toBeGreaterThanOrEqual(4.5);
    }
  });
});
