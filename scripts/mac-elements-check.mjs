// Checks the macOS control reader on a real Mac, without a model or the app:
//   node scripts/mac-elements-check.mjs
// You then have 5 seconds to click into the window to read (Calculator, say).
// It prints the controls Hover would list for that window, then the raw output.
// macOS asks once to let your terminal app control the computer
// (System Settings → Privacy & Security → Accessibility); the reader needs that.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

if (process.platform !== 'darwin') {
  console.error('This check is for macOS.');
  process.exit(1);
}

const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hover-mac-')), 'mac-elements.mjs');
await build({ entryPoints: ['src/main/actions/mac-elements.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error' });
const { macElementsCommand, parseMacElements, SEPARATORS } = await import(pathToFileURL(out).href);

console.log('Click into the window to read. Reading in 5 seconds...');
await new Promise((r) => setTimeout(r, 5000));

const cmd = macElementsCommand(process.pid);
const started = Date.now();
execFile(cmd.file, cmd.args, { maxBuffer: 4 * 1024 * 1024, timeout: 10_000 }, (err, stdout, stderr) => {
  const ms = Date.now() - started;
  if (err) {
    console.error(`osascript failed after ${ms} ms:\n${stderr || err.message}`);
    process.exit(1);
  }
  const list = parseMacElements(stdout);
  if (list === null) {
    console.log('Not allowed to read other apps. Allow your terminal app under System Settings → Privacy & Security → Accessibility, then run this again.');
    return;
  }
  console.log(`${list.length} controls in ${ms} ms:`);
  list.forEach((e, i) => console.log(`${String(i + 1).padStart(3)} ${e.kind} "${e.name}" at ${e.x},${e.y} size ${e.width}x${e.height}`));
  console.log('\nRaw output (fields separated by |, controls by new lines):');
  console.log(stdout.split(SEPARATORS.record).map((r) => r.split(SEPARATORS.field).join(' | ')).join('\n').slice(0, 4000) || '(empty)');
});
