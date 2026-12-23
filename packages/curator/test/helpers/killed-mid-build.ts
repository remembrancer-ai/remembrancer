// A Curator that loses its power (#873): queues a build of each wiki named, and once the first has
// started, is killed with no chance to clean up. Run as its own process by cut-off-builds.test.ts.
//   tsx killed-mid-build.ts <curator.db> <wiki title>...
import { BackgroundBuilds } from '../../src/background-builds.js';
import { startOnDemandCuration, type CoreDeps } from '../../src/core.js';
import { openCuratorDb } from '../../src/db/connection.js';
import { projectWikiRoots, topicWikiRoots } from '../../src/db/wiki-roots.js';
import { CurationQueue } from '../../src/queue.js';

const [dbPath, ...titles] = process.argv.slice(2) as [string, ...string[]];
const db = openCuratorDb(dbPath);
const never = new Promise<never>(() => {});
// The build's first Engine read never answers, so it is under way for as long as the process lives.
const engine = new Proxy({}, { get: (_target, name) => name === 'then' ? undefined : name === 'listActiveProjects'
  ? async () => [...projectWikiRoots(db), ...topicWikiRoots(db)].map(root => ({ id: root.root_node_id, title: root.root_title, file_path: '', status: 'open' }))
  : () => never });
const builds = new BackgroundBuilds(() => {});
const deps = { engine, llm: {}, queue: new CurationQueue(), db, builds,
  config: { activeStatuses: ['open'], curatorTz: 'UTC', topicEarlyRefreshAssessmentCap: 5 } } as unknown as CoreDeps;

for (const project of titles) await startOnDemandCuration(deps, builds, { project, force: true, dryRun: false }, 'on-demand');
const keepAlive = setInterval(() => {
  if (db.prepare('SELECT 1 FROM wiki_builds WHERE started_at IS NOT NULL').get()) {
    clearInterval(keepAlive);
    process.kill(process.pid, 'SIGKILL');
  }
}, 10);
