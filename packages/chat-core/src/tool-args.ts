type JsonSchema = Record<string, unknown>;

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The JSON types a schema allows, through its references (`#/definitions/…`) and alternatives. */
function allowedTypes(schema: unknown, root: JsonSchema, depth = 0): string[] {
  if (!isObject(schema) || depth > 8) return [];
  if (typeof schema.$ref === 'string' && schema.$ref.startsWith('#/')) {
    const target = schema.$ref.slice(2).split('/').reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), root);
    return allowedTypes(target, root, depth + 1);
  }
  const own = Array.isArray(schema.type) ? schema.type : [schema.type];
  const alternatives = [schema.anyOf, schema.oneOf, schema.allOf].flatMap((list) => (Array.isArray(list) ? list : []));
  return [...own.filter((t): t is string => typeof t === 'string'), ...alternatives.flatMap((s) => allowedTypes(s, root, depth + 1))];
}

/**
 * A tool's arguments with any list or object the model wrote as text read as what it is: `types` sent as
 * the string `["task"]`. Some models write one wherever the tool's schema names a shared definition rather
 * than a type, as Engine's do to stay short, and the call was then refused, however often it was tried.
 * Text stays text where the schema allows text, or where it isn't JSON of a type the schema allows.
 */
export function readArgsWrittenAsText(input: unknown, schema: JsonSchema): unknown {
  if (!isObject(input) || !isObject(schema.properties)) return input;
  let out = input;
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) continue;
    const allowed = allowedTypes(schema.properties[key], schema);
    if (allowed.includes('string')) continue;
    let read: unknown;
    try { read = JSON.parse(value); } catch { continue; }
    if (allowed.includes(Array.isArray(read) ? 'array' : 'object')) out = { ...out, [key]: read };
  }
  return out;
}
