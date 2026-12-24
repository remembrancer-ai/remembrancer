import { useEffect, useRef, useState, type FormEvent } from 'react';
import { descriptorsFor, isModelProvider, MODEL_PROVIDERS, PROVIDERS, type ModelCatalogEntry, type ModelJobRow, type ModelProvider } from '@vault/settings-registry';
import { applyLabel, formatContextLength, groupHeading, groupOf, OVERWRITE_LABEL, parsePriceForm, priceText, rowLines, SOURCE_LABELS, summaryLine, toggleArgs, type DiscoveredModelRow, type PriceFormValues, type RefreshReport } from '@vault/client-core/models';
import { useAction, useTool } from '../lib/data.js';
import { usePhone } from '../lib/phone.js';
import { counted, dayText } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { sayTrouble, wrote } from '../lib/toasts.js';
import { openNote, useVault } from '../lib/vault.js';
import { Icon } from '../ui/icon.js';
import { Button, Dialog, Loading, Menu, Pair, Pill, Quiet, Row, Section, Shown, Switch, Trouble } from '../ui/parts.js';
import { Setting } from './setting.js';
import { inheritedModel, plain, type Overview } from './settings.js';

export const providerName = (provider: string): string => (isModelProvider(provider) ? PROVIDERS[provider].label : provider === 'local' ? 'on this computer' : provider.charAt(0).toUpperCase() + provider.slice(1));

/** Why a job runs on what it does. */
export function whyText(job: ModelJobRow): string {
  if (job.source === 'fixed') return 'Can’t be changed';
  if (job.source === 'inherited') return `Uses ${inheritedModel(job.inherited_from ?? 'model')}, as none is set for this job`;
  return job.source === 'default' ? 'Default' : 'Set for this job';
}

function Jobs({ jobs }: { jobs: ModelJobRow[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const phone = usePhone();
  const ORDER = ['chat', 'curator', 'engine'];
  const settingOf = (job: ModelJobRow) => (job.key ? descriptorsFor(job.domain).filter((descriptor) => [job.key, ...(job.max_tokens ?? []).map((cap) => cap.key), ...(job.reasoning ?? []).map((cap) => cap.key)].includes(descriptor.key)) : []);
  const sorted = [...jobs].sort((a, b) => ORDER.indexOf(a.domain) - ORDER.indexOf(b.domain));
  const about = (job: ModelJobRow) => <>{plain(job.does)}{job.inactive && <><br />Not in use: {plain(job.inactive)}.</>}{job.client_dependent && <><br />{plain(job.client_dependent).replace(/^./, (letter) => letter.toUpperCase())}.</>}</>;
  const trouble = (job: ModelJobRow) => (job.unresolved || job.issue ? <Pill tone="blocked">{plain(job.issue ?? job.unresolved!)}</Pill> : null);
  if (phone) {
    const shown = sorted.find((job) => `${job.domain}:${job.job}` === open);
    return (
      <section className="wa-card"><header className="wa-card-head"><h2>Model for each job</h2></header>
        {sorted.map((job) => (
          <button key={`${job.domain}:${job.job}`} type="button" className="wa-row" onClick={() => setOpen(`${job.domain}:${job.job}`)}>
            <span className="wa-row-text">{job.label}{(job.unresolved || job.issue) && <span className="wa-dot is-blocked" title="This job has a problem" />}</span><span className="wa-row-value">{job.model?.title ?? 'Nothing'}</span><Icon name="right" className="wa-faint" />
          </button>
        ))}
        {shown && <Dialog title={shown.label} onClose={() => setOpen(null)}><p className="wa-lede">{about(shown)}</p>{trouble(shown)}
          <p className="wa-lede">{shown.model ? `${shown.model.title}, ${providerName(shown.model.provider)}` : 'Nothing'}. {whyText(shown)}.</p>
          {shown.key && <div className="wa-settings">{settingOf(shown).map((descriptor) => <Setting key={descriptor.key} descriptor={descriptor} />)}</div>}</Dialog>}
      </section>
    );
  }
  return (
    <section className="wa-card"><header className="wa-card-head"><h2>Model for each job</h2></header>
      {sorted.map((job) => (
        <div key={`${job.domain}:${job.job}`} className="wa-job">
          <Row title={job.label} note={about(job)}>
            {trouble(job)}
            <span className={job.inactive ? 'wa-dim' : ''} title={whyText(job)}>{job.model ? `${job.model.title}, ${providerName(job.model.provider)}` : 'Nothing'}</span>
            {job.key ? <Button pressed={open === `${job.domain}:${job.job}`} onClick={() => setOpen(open === `${job.domain}:${job.job}` ? null : `${job.domain}:${job.job}`)}>Change</Button> : <span className="wa-dim">fixed</span>}
          </Row>
          {open === `${job.domain}:${job.job}` && <div className="wa-settings"><p className="wa-lede">{whyText(job)}.</p>{settingOf(job).map((descriptor) => <Setting key={descriptor.key} descriptor={descriptor} />)}</div>}
        </div>
      ))}
    </section>
  );
}

const EMPTY: PriceFormValues = { input: '', output: '', cacheRead: '', cacheWrite: '' };

function PriceFields({ value, onChange }: { value: PriceFormValues; onChange: (next: PriceFormValues) => void }) {
  const field = (key: keyof PriceFormValues, label: string) => <label key={key}><span>{label}</span><input className="wa-input" inputMode="decimal" value={value[key]} onChange={(event) => onChange({ ...value, [key]: event.target.value })} /></label>;
  return <div className="wa-prices">{field('input', 'Input')}{field('output', 'Output')}{field('cacheRead', 'Cache read (optional)')}{field('cacheWrite', 'Cache write (optional)')}</div>;
}

/** The note a catalog model is kept in. */
async function noteOf(title: string, settingsDir: string): Promise<string> {
  return (await engine.run<{ id: string }>('get-node', toggleArgs(title, true, settingsDir).getNode)).data.id;
}

function SetPrice({ model, onClose }: { model: ModelCatalogEntry; onClose: () => void }) {
  const { map } = useVault();
  const { pricing } = model;
  const [value, setValue] = useState<PriceFormValues>(pricing ? { input: String(pricing.input), output: String(pricing.output), cacheRead: String(pricing.cacheRead ?? ''), cacheWrite: String(pricing.cacheWrite ?? '') } : EMPTY);
  const { busy, error, run } = useAction();
  const save = (event: FormEvent): void => {
    event.preventDefault();
    void run(async () => {
      const parsed = parsePriceForm(value);
      if (!parsed.ok) throw new Error(`${parsed.message}.`);
      const price = parsed.pricing;
      const { data } = await engine.run<{ operation_id?: string }>('update-node', { node_id: await noteOf(model.title, map.settingsDir), set_fields: { price_input: price.input, price_output: price.output, price_cache_read: price.cache_read ?? null, price_cache_write: price.cache_write ?? null, price_source: 'manual', price_checked: null } });
      wrote(`Price of ${model.title} set.`, data.operation_id);
      onClose();
    });
  };
  return (
    <Dialog title={`Price of ${model.title}`} onClose={onClose} keep={busy}>
      <form className="wa-form" onSubmit={save}>
        <p className="wa-dim">Dollars per million tokens. Refreshing prices keeps a price you set by hand, unless you choose otherwise.</p>
        <PriceFields value={value} onChange={setValue} />{error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy}>{busy ? 'Saving…' : 'Set price'}</Button></div>
      </form>
    </Dialog>
  );
}

/** Finds models at a provider and adds them to the catalog. */
function Discover({ keys, onClose }: { keys: Record<string, boolean>; onClose: () => void }) {
  const usable = MODEL_PROVIDERS.filter((provider) => provider === 'openrouter' || keys[provider]);
  const [provider, setProvider] = useState<ModelProvider>(usable[0] ?? 'openrouter');
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [vision, setVision] = useState(false);
  const [every, setEvery] = useState(false);
  const [pricing, setPricing] = useState<{ row: DiscoveredModelRow; value: PriceFormValues } | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => { const timer = setTimeout(() => setQuery(typed.trim()), 350); return () => clearTimeout(timer); }, [typed]);
  const read = useTool<{ models: DiscoveredModelRow[]; total_before_limit: number }>(engine, 'discover-models', { provider, limit: 50, ...(query ? { query } : {}), ...(vision ? { vision: true } : {}), ...(every && provider === 'fireworks' ? { include_non_serverless: true } : {}) });
  const add = (row: DiscoveredModelRow, price?: PriceFormValues): void => void run(async () => {
    const parsed = price && Object.values(price).some((text) => text.trim() !== '') ? parsePriceForm(price) : undefined;
    if (parsed && !parsed.ok) throw new Error(`${parsed.message}.`);
    const { data } = await engine.run<{ title: string }>('add-model', { provider: row.provider, model: row.model, ...(parsed ? { pricing: parsed.pricing } : {}) });
    wrote(`${data.title} added.`);
    setPricing(null);
    read.reload();
  });
  return (
    <Dialog title="Find models" wide onClose={onClose}>
      <div className="wa-form">
        <div className="wa-bar is-plain"><select className="wa-select" aria-label="Provider" value={provider} onChange={(event) => setProvider(event.target.value as ModelProvider)}>{MODEL_PROVIDERS.map((name) => <option key={name} value={name} disabled={!usable.includes(name)}>{PROVIDERS[name].label}{!usable.includes(name) && ' (no key)'}</option>)}</select>
          <input className="wa-input wa-spring" type="search" aria-label="Name" placeholder="Name or id" value={typed} onChange={(event) => setTyped(event.target.value)} />
          <label className="wa-check"><input type="checkbox" checked={vision} onChange={(event) => setVision(event.target.checked)} /><span>Reads images</span></label>
          {provider === 'fireworks' && <label className="wa-check" title="Some of these work right away"><input type="checkbox" checked={every} onChange={(event) => setEvery(event.target.checked)} /><span>Include models not marked ready</span></label>}</div>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-card wa-choices"><Shown read={read} empty={(data) => data.models.length === 0 && 'No model by that name.'}>{(data) => <>{data.models.map((row) => (
          <div key={row.model}>
            <Row title={row.displayName} note={[row.model, ...(row.contextLength ? [`${formatContextLength(row.contextLength)} context`] : []), ...(row.vision ? ['reads images'] : []), ...(row.tools ? [] : ['can’t use tools']), row.pricing ? `$${row.pricing.input} in, $${row.pricing.output} out` : 'no listed price', ...(row.deprecated ? ['being retired'] : [])].join(' · ')}>
              {row.inCatalog ? <span className="wa-dim">In your catalog</span> : <Button look="outline" disabled={busy} onClick={() => (row.pricing ? add(row) : setPricing({ row, value: EMPTY }))}>Add{!row.pricing && '…'}</Button>}</Row>
            {pricing?.row.model === row.model && <form className="wa-form" onSubmit={(event) => { event.preventDefault(); add(row, pricing.value); }}><p className="wa-dim">{PROVIDERS[row.provider].label} lists no price. The Curator can’t use a model without a price while it has a daily limit. Dollars per million tokens:</p><PriceFields value={pricing.value} onChange={(value) => setPricing({ row, value })} /><div className="wa-actions"><Button onClick={() => setPricing(null)}>Cancel</Button><Button submit look="primary" disabled={busy}>{Object.values(pricing.value).some((text) => text.trim()) ? 'Add with this price' : 'Add without a price'}</Button></div></form>}
          </div>
        ))}{data.total_before_limit > data.models.length && <Quiet>{data.total_before_limit - data.models.length} more. Type more of the name.</Quiet>}</>}</Shown></div>
      </div>
    </Dialog>
  );
}

/** Looks prices up where each provider lists them, and writes the ones that changed. */
export function RefreshPrices({ onClose }: { onClose: () => void }) {
  const [overwrite, setOverwrite] = useState(false);
  const [report, setReport] = useState<RefreshReport | null>(null);
  const { busy, error, run } = useAction();
  const latest = useRef(0);
  useEffect(() => {
    const mine = ++latest.current;
    setReport(null);
    void run(() => engine.run<RefreshReport>('refresh-model-pricing', { dry_run: true, overwrite_manual: overwrite })).then((answer) => { if (answer && mine === latest.current) setReport(answer.data); });
    return () => { latest.current++; };
  }, [overwrite, run]);
  const write = (): void => void run(async () => { const { data } = await engine.run<RefreshReport>('refresh-model-pricing', { dry_run: false, overwrite_manual: overwrite }); setReport(data); wrote(summaryLine(data), data.operation_id); });
  return (
    <Dialog title="Refresh prices" wide onClose={onClose} keep={busy && report !== null}>
      <div className="wa-form">
        {report?.dry_run !== false && <label className="wa-check"><input type="checkbox" checked={overwrite} disabled={busy} onChange={(event) => setOverwrite(event.target.checked)} /><span>{OVERWRITE_LABEL}</span></label>}
        {error && <Trouble>{error}</Trouble>}
        {!report ? !error && <Loading>Asking each provider…</Loading> : <>
          <p>{summaryLine(report)}</p>
          {(['write', 'kept', 'none'] as const).map((group) => { const rows = report.models.filter((row) => groupOf(row) === group); return rows.length > 0 && <Section key={group} title={groupHeading(group, rows, report.dry_run)}>{rows.map((row) => <Row key={row.title} title={row.title} note={rowLines(row).map((line) => <span key={line} className="wa-line">{line}</span>)} />)}</Section>; })}
        </>}
        <div className="wa-actions"><Button onClick={onClose}>{report?.dry_run === false ? 'Close' : 'Cancel'}</Button>{report?.dry_run !== false && <Button look="primary" disabled={busy || !report || (report.would_write ?? 0) === 0} onClick={write}>{busy && report ? 'Writing…' : applyLabel(report?.would_write ?? 0)}</Button>}</div>
      </div>
    </Dialog>
  );
}

/** A model's price and where it came from, which a wide window has in the table. */
const sourceText = (model: ModelCatalogEntry): string => (model.pricing ? `${SOURCE_LABELS[model.priceSource ?? 'manual'] ?? model.priceSource}${model.priceChecked ? `, ${dayText(model.priceChecked)}` : ''}` : '');

/** The models the suite may use, and which job uses which. */
export function Models({ onRefresh }: { /** Opens "Refresh prices", which a phone has in the page's More menu. */ onRefresh: () => void }) {
  const { settings, map } = useVault();
  const phone = usePhone();
  const [finding, setFinding] = useState(false);
  const [looking, setLooking] = useState<ModelCatalogEntry | null>(null);
  const [pricing, setPricing] = useState<ModelCatalogEntry | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const models = settings.data?.domains.models;
  const jobs = (settings.data as Overview | undefined)?.model_jobs ?? [];
  if (!models) return settings.error ? <Trouble retry={settings.reload}>{settings.error}</Trouble> : <Loading />;
  const keys = models.providers ?? {};
  const toggle = (model: ModelCatalogEntry): void => {
    setBusy(model.title);
    noteOf(model.title, map.settingsDir).then((id) => engine.run<{ operation_id?: string }>('update-node', { node_id: id, set_fields: toggleArgs(model.title, model.enabled, map.settingsDir).setFields }))
      .then(({ data }) => wrote(`${model.title} is ${model.enabled ? 'off' : 'on'}.`, data.operation_id), sayTrouble).finally(() => setBusy(null));
  };
  const openNode = (model: ModelCatalogEntry): void => { noteOf(model.title, map.settingsDir).then((id) => openNote({ nodeId: id }), sayTrouble); };
  const switchOf = (model: ModelCatalogEntry) => <Switch on={model.enabled} disabled={busy !== null} label={`Use ${model.title}`} onChange={() => toggle(model)} />;
  const find = <Button look={phone ? undefined : 'primary'} icon="plus" onClick={() => setFinding(true)}>Find models…</Button>;
  const unpriced = models.catalog.filter((model) => model.enabled && !model.pricing).length;
  return (
    <>
      <section className="wa-card"><header className="wa-card-head"><h2>Available models</h2>{!phone && <><Button onClick={onRefresh}>Refresh prices…</Button>{find}</>}</header>
        {unpriced > 0 && <div className="wa-strip">{counted(unpriced, 'model has', 'models have')} no price, so the Curator can’t use {unpriced === 1 ? 'it' : 'them'} while it has a daily limit.</div>}
        {phone ? <>{models.catalog.map((model) => (
          <div key={model.title} className="wa-model"><button type="button" className="wa-item" onClick={() => setLooking(model)}><span>{model.title}</span><span className="wa-item-line">{[providerName(model.provider), ...(keys[model.provider] === false ? ['no key'] : []), ...(model.pricing ? [] : ['no price'])].join(' · ')}</span></button>{switchOf(model)}</div>
        ))}<div className="wa-model-add">{find}</div></> : <div className="wa-scroll-x"><table className="wa-table"><thead><tr><th>Model</th><th>Provider</th><th>On</th><th className="is-num">Context</th><th>Price per million tokens</th><th>Price source</th><th /></tr></thead><tbody>
          {models.catalog.map((model) => (
            <tr key={model.title}><td>{model.title}{model.vision && <span className="wa-faint"> · reads images</span>}</td><td className="wa-dim">{providerName(model.provider)}{keys[model.provider] === false && ' · no key'}</td>
              <td>{switchOf(model)}</td><td className="is-num wa-dim">{model.contextLength ? formatContextLength(model.contextLength) : '—'}</td>
              <td>{model.pricing ? priceText({ input: model.pricing.input, output: model.pricing.output }) : <Button look="outline" onClick={() => setPricing(model)}>Set a price…</Button>}</td>
              <td className="wa-dim">{sourceText(model)}</td>
              <td className="is-end"><Menu icon="more" label={`${model.title}: more`} align="right" items={[{ label: 'Set the price…', icon: 'coins', run: () => setPricing(model) }, { label: 'Open its node', icon: 'file', run: () => openNode(model) }]} /></td></tr>
          ))}
        </tbody></table></div>}</section>
      <Jobs jobs={jobs} />
      {finding && <Discover keys={keys} onClose={() => setFinding(false)} />}
      {looking && <Dialog title={looking.title} onClose={() => setLooking(null)}>
        <dl className="wa-pairs"><Pair name="Provider">{providerName(looking.provider)}{keys[looking.provider] === false && ' · no key'}</Pair><Pair name="Context">{looking.contextLength ? formatContextLength(looking.contextLength) : 'Not known'}{looking.vision && ' · reads images'}</Pair>
          <Pair name="Price per million tokens">{looking.pricing ? priceText({ input: looking.pricing.input, output: looking.pricing.output }) : 'None set'}</Pair>{looking.pricing && <Pair name="Price source">{sourceText(looking)}</Pair>}</dl>
        <div className="wa-form"><div className="wa-actions"><Button onClick={() => { setLooking(null); openNode(looking); }}>Open its node</Button><Button look="primary" onClick={() => { setLooking(null); setPricing(looking); }}>Set the price…</Button></div></div>
      </Dialog>}
      {pricing && <SetPrice model={pricing} onClose={() => setPricing(null)} />}
    </>
  );
}
