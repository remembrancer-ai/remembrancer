import { loadRuntimeConfig } from './settings.js';
import { createDispatchingLlmClient } from './llm/index.js';
import { providerForModel } from './llm/provider-for-model.js';
import { MEMORY_CHECK_FIXTURES, scoreMemoryCheck } from './eval/memory-check-fixtures.js';
import { evalModel, evalPricing } from './eval/model-ref.js';
import { CallMeter, flagValue, resultLine, wantsResultLine } from './eval/result.js';
import { jobModel } from './job-model.js';
import { checkQuestions, verdictsFrom } from './memory-check/questions.js';
import type { CheckVerdict } from './engine.js';

/**
 * Live eval of the nightly memory check: ask about every fixture with the check's own requests, a few at
 * a time as it does, and score each verdict exactly. Writes nothing. Run it on the production model
 * after a change to the check's prompt, more than once (results vary run to run):
 *   npm run eval:memory-check [-- --model "<ref>"] [--json]
 * `--json` adds one result line for `npm run eval:models` (#570).
 */
const PER_REQUEST = 5;

async function main(): Promise<void> {
  const { bootstrap, config, engine, catalog } = await loadRuntimeConfig();
  try {
    const argv = process.argv.slice(2);
    const target = evalModel(catalog, config.modelProviders, jobModel(config, 'memoryCheckModel'), flagValue(argv, '--model'));
    const meter = new CallMeter(target, evalPricing(config.modelPricing, catalog));
    const llm = meter.wrap(createDispatchingLlmClient(bootstrap.llmKeys, providerForModel(config.modelProviders), { reasoningEffort: config.reasoningEffort }));

    const verdicts = new Map<number, CheckVerdict>();
    for (const { ask, request } of checkQuestions(config, target.model, MEMORY_CHECK_FIXTURES.map(({ packet }) => packet), PER_REQUEST)) {
      if (ask.kind !== 'check') continue;
      try {
        for (const verdict of verdictsFrom((await llm.structuredCall(request)).output, ask)) verdicts.set(verdict.memory_id, verdict);
      } catch (err) {
        console.log(`failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    for (const { id, packet } of MEMORY_CHECK_FIXTURES) {
      const got = verdicts.get(packet.memory_id);
      console.log(`## ${id}\n  got ${got === undefined ? 'no answer' : got.verdict}${got?.now_reads === undefined ? '' : `: ${got.now_reads}`}${got?.ask === undefined ? '' : ` (asks: ${got.ask})`}`);
    }

    const { correct, total, mismatches } = scoreMemoryCheck(MEMORY_CHECK_FIXTURES, verdicts);
    console.log(`\n== memory check eval: ${correct}/${total} exact (model ${target.model})`);
    for (const m of mismatches) console.log(`  MISMATCH ${m}`);
    if (wantsResultLine(argv)) {
      console.log(resultLine({ version: 1, eval: 'memory-check', score: { kind: 'exact', correct, total }, failures: total - verdicts.size, job: meter.calls }));
    }
  } finally {
    await engine.close();
  }
}

main().catch((err) => {
  console.error(`[eval-memory-check] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
