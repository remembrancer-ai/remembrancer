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
          <Pair name="Engine"><Pill tone={stats.error ? 'blocked' : 'done'}>{stats.error ? 'Not answering' : 'Connected'}</Pill> <span className="wa-dim">Runs the vault and this page</span></Pair>
          <Pair name="Curator">{!session.curator ? <><Pill tone="todo">Not connected</Pill> <span className="wa-dim">Needed for wikis and paid runs</span></> : <><Pill tone={status.error ? 'blocked' : 'done'}>{status.error ? 'Not answering' : 'Connected'}</Pill>{status.data && <span className="wa-dim"> running since {timeText(status.data.server.started_at)}</span>}</>}</Pair>
          <Pair name="This address">{location.origin}</Pair>
          <Pair name="Settings folder">{map.settingsDir}/</Pair>
        </dl>
        {stats.error && <Trouble retry={stats.reload}>{stats.error}</Trouble>}{status.error && <Trouble retry={status.reload}>{status.error}</Trouble>}
        {!session.curator && <Quiet>To connect it, give the Engine a Curator token in WEB_APP_CURATOR_TOKEN and restart it. The Engine’s README explains how.</Quiet>}
      </section>
      <section className="wa-card"><Section title="API keys">
        {Object.entries(keys).map(([provider, there]) => <Row key={provider} title={providerName(provider)} note={USED_FOR[provider]}>{there === null ? <span className="wa-dim">Unknown while reading recordings is turned off</span> : there ? <Pill tone="done">Key set</Pill> : <span className="wa-dim">{isModelProvider(provider) ? PROVIDERS[provider].apiKeyEnv : KEY_NAMES[provider]} is not set</span>}</Row>)}
        <Quiet>Keys are set in the Engine’s environment file. This page can’t show or change them.</Quiet>
      </Section></section>
      <section className="wa-card"><Section title="Access from other devices"><Quiet>This page opens only on the computer the Engine runs on. To open it elsewhere, add an https address to WEB_APP_ORIGINS and point that address at the Engine, through a private network or a tunnel.</Quiet></Section></section>
    </>
  );
}
