import { noteTypesByName } from '@vault/viz-ui';
import { readNoteTypes, readTypesNamed, type DefinedType, type DefinedTypes } from '@vault/client-core/fields';
import type { VaultPluginSettings } from '../settings.js';
import { ReadIndex } from './read-index.js';
import { unwrapEnvelope } from './client.js';
import { connectEngine } from './transport.js';

// The types themselves, their fields and which of them may be edited (editableFields) are shared with
// the web app: @vault/client-core/fields. Here is how the plugin reads and keeps them.
export {
  editableFields, engineWrites, readNoteTypes, storedNoteTypes,
  type DefinedField, type DefinedType, type DefinedTypes, type EditableField, type FieldRule,
} from '@vault/client-core/fields';

/** Read the types over a short-lived connection. */
export async function readNoteTypesOver(settings: Pick<VaultPluginSettings, 'engineUrl' | 'token'>): Promise<DefinedType[]> {
  const conn = await connectEngine(settings.engineUrl, settings.token);
  try { return await readNoteTypes(conn.call); } finally { await conn.close().catch(() => {}); }
}

/** Make a type in Engine (#1030), with no fields yet, and read it as the vault has it. Rejects, saying why, when
 *  Engine doesn't make it. An empty directory is the top of the vault. */
export async function createTypeOver(settings: Pick<VaultPluginSettings, 'engineUrl' | 'token'>, { name, directory }: { name: string; directory: string }): Promise<DefinedType> {
  const conn = await connectEngine(settings.engineUrl, settings.token);
  try {
    const env = unwrapEnvelope<unknown>(await conn.call({
      name: 'create-schema', arguments: { name, field_claims: [], ...(directory === '' ? {} : { default_directory: directory }) },
    }));
    if (!env.ok) throw new Error(env.error?.message ?? 'Engine did not make the type');
    const [type] = await readTypesNamed(conn.call, [name]);
    if (type === undefined) throw new Error('Engine made the type and does not list it');
    return type;
  } finally { await conn.close().catch(() => {}); }
}

/** The vault's types, known without waiting (ReadIndex); none until a read or a stored copy. */
export class NoteTypesIndex extends ReadIndex<readonly DefinedType[]> {
  private listed: readonly DefinedType[] | null = null;
  private named: DefinedTypes = new Map();

  constructor(read: () => Promise<readonly DefinedType[]>, now: () => number = Date.now) {
    super(read, [], now);
  }

  /** A type made just now, known before the next read lists it. */
  add(type: DefinedType): void { this.set([...this.current().filter(one => one.name !== type.name), type]); }

  /** The last known types, by name. The same map until a read changes them. */
  readonly byName = (): DefinedTypes => {
    const types = this.current();
    if (types !== this.listed) { this.listed = types; this.named = noteTypesByName(types); }
    return this.named;
  };
}
