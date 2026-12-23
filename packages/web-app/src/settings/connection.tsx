import { isModelProvider, PROVIDERS } from '@vault/settings-registry';
import { useTool } from '../lib/data.js';
import { timeText } from '../lib/format.js';
import { curator, engine } from '../lib/server.js';
import type { CuratorStatus, VaultStats } from '../lib/types.js';
import { useVault } from '../lib/vault.js';
import { Pair, Pill, Quiet, Row, Section, Trouble } from '../ui/parts.js';
import { providerName } from './models.js';

const USED_FOR: Record<string, string> = { gemini: 'Reading pictures and scanned PDFs', fireworks: 'Chat, the Curator, merging memories', anthropic: 'Chat and the Curator', openrouter: 'Chat and the Curator', openai: 'Chat and the Curator', deepgram: 'Transcribing recordings' };
const KEY_NAMES: Record<string, string> = { gemini: 'GEMINI_API_KEY', deepgram: 'DEEPGRAM_API_KEY' };

/** What the app is connected to, and which keys the Engine holds. Keys are never shown or sent here. */
export function Connection() {
  const { settings, session, map } = useVault();
  const stats = useTool<VaultStats>(engine, 'vault-stats');
  const status = useTool<CuratorStatus>(curator, 'curator-status', session.curator ? {} : null);
  const held = settings.data?.domains.models?.providers ?? {};
  const audio = stats.data?.extractors;
  // The recordings' key is known by its reader: at work, or missing its key. With reading turned off, it is neither.
  const deepgram = audio?.active.some((reader) => reader.mediaType === 'audio') ? true : audio?.unavailable.some((reader) => reader.missingKey === KEY_NAMES['deepgram']) ? false : null;
  const keys: Record<string, boolean | null> = { ...held, ...(audio ? { deepgram } : {}) };
  return (
    <>
      <section className="wa-card"><header className="wa-card-head"><h2>Services</h2></header>
        <dl className="wa-pairs">
          <Pair name="Engine"><Pill tone={stats.error ? 'blocked' : 'done'}>{stats.error ? 'Not answering' : 'Connected'}</Pill> <span className="wa-dim">It serves this page and holds the vault</span></Pair>
          <Pair name="Curator">{!session.curator ? <><Pill tone="todo">Not connected</Pill> <span className="wa-dim">Wikis and paid runs need it</span></> : <><Pill tone={status.error ? 'blocked' : 'done'}>{status.error ? 'Not answering' : 'Connected'}</Pill>{status.data && <span className="wa-dim"> running since {timeText(status.data.server.started_at)}</span>}</>}</Pair>
          <Pair name="This address">{location.origin}</Pair>
          <Pair name="Settings folder">{map.settingsDir}/</Pair>
        </dl>
        {stats.error && <Trouble retry={stats.reload}>{stats.error}</Trouble>}{status.error && <Trouble retry={status.reload}>{status.error}</Trouble>}
        {!session.curator && <Quiet>To connect it, give the Engine a Curator token in WEB_APP_CURATOR_TOKEN and start it again. The Engine’s README says how.</Quiet>}
      </section>
      <section className="wa-card"><Section title="Keys the Engine holds">
        {Object.entries(keys).map(([provider, there]) => <Row key={provider} title={providerName(provider)} note={USED_FOR[provider]}>{there === null ? <span className="wa-dim">Not known while recordings aren’t read</span> : there ? <Pill tone="done">Key set</Pill> : <span className="wa-dim">{isModelProvider(provider) ? PROVIDERS[provider].apiKeyEnv : KEY_NAMES[provider]} is not set</span>}</Row>)}
        <Quiet>Keys live in the Engine’s environment file on the computer it runs on. This page can neither read nor set them.</Quiet>
      </Section></section>
      <section className="wa-card"><Section title="Opening this from elsewhere"><Quiet>It answers only on the computer the Engine runs on, until you name an https address in WEB_APP_ORIGINS. How that address reaches the Engine is up to you: a private network, or a tunnel.</Quiet></Section></section>
    </>
  );
}
