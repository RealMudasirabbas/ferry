// Command line: node src/cli.ts <source...> <destination> [--move] [--verify] [--conflict=overwrite|rename|skip] [--threads=16]
import './threads.ts'; // must come first: sizes Node's file I/O thread pool before any file access
import { CopyJob, type Conflict } from './copy-engine.ts';
import { formatBytes, formatTime } from './format.ts';

const args = process.argv.slice(2);
const flags = new Map<string, string | undefined>(
  args.filter((a) => a.startsWith('--')).map((a): [string, string | undefined] => {
    const [k, v] = a.slice(2).split('=');
    return [k, v];
  }),
);
const paths = args.filter((a) => !a.startsWith('--'));
if (paths.length < 2) {
  console.log('Usage: ferry <source...> <destination> [--move] [--verify] [--conflict=overwrite|rename|skip] [--threads=16]');
  process.exit(1);
}

const job = new CopyJob({
  sources: paths.slice(0, -1),
  dest: paths.at(-1)!,
  mode: flags.has('move') ? 'move' : 'copy',
  verify: flags.has('verify'),
  conflict: (flags.get('conflict') as Conflict | undefined) ?? 'skip-identical',
  concurrency: Number(flags.get('threads') ?? 16),
});

const quiet = flags.has('quiet');
let last = 0;
job.on('update', () => {
  if (quiet || Date.now() - last < 500) return;
  last = Date.now();
  const s = job.snapshot();
  const pct = s.totalBytes ? ((s.doneBytes / s.totalBytes) * 100).toFixed(1) : '0.0';
  process.stdout.write(`\r${s.status.padEnd(9)} ${pct.padStart(5)}%  ${s.doneFiles}/${s.totalFiles} files  ${formatBytes(s.speed)}/s  ETA ${s.eta == null ? '?' : formatTime(s.eta)}   `);
});
process.on('SIGINT', () => job.cancel());

await job.run();
const s = job.snapshot();
console.log(
  `\n${s.status}: ${s.doneFiles} files (${formatBytes(s.doneBytes)}) in ${formatTime(s.elapsed)}` +
    `, ${s.skippedFiles} skipped, ${s.errors.length} errors` +
    (s.elapsed > 0 ? `, average ${formatBytes(s.doneBytes / s.elapsed)}/s` : ''),
);
for (const e of s.errors.slice(0, 20)) console.log(`  ✘ ${e.path}: ${e.message}`);
process.exitCode = s.errors.length ? 2 : 0;
