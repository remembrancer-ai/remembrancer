/** A model's price for add-model's `pricing` argument, in USD per million tokens. */
export interface ModelPricingInput {
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
}

export interface PriceFormValues { input: string; output: string; cacheRead: string; cacheWrite: string }

/** Validate the price form: input and output are required, cache prices optional (blank
 *  leaves them out). Every price must be a finite number of zero or more. */
export function parsePriceForm(values: PriceFormValues): { ok: true; pricing: ModelPricingInput } | { ok: false; message: string } {
  const read = (raw: string, label: string, required: boolean): number | undefined | string => {
    const text = raw.trim();
    if (text === '') return required ? `Enter the ${label} price` : undefined;
    const n = Number(text);
    return Number.isFinite(n) && n >= 0 ? n : `The ${label} price must be a number of 0 or more`;
  };
  const input = read(values.input, 'input', true);
  const output = read(values.output, 'output', true);
  const cacheRead = read(values.cacheRead, 'cache read', false);
  const cacheWrite = read(values.cacheWrite, 'cache write', false);
  for (const v of [input, output, cacheRead, cacheWrite]) if (typeof v === 'string') return { ok: false, message: v };
  return { ok: true, pricing: {
    input: input as number, output: output as number,
    ...(cacheRead !== undefined ? { cache_read: cacheRead as number } : {}),
    ...(cacheWrite !== undefined ? { cache_write: cacheWrite as number } : {}),
  } };
}
