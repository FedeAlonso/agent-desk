import assert from 'node:assert/strict';
import { readFile, readdir, access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const asar = createRequire(import.meta.url)('@electron/asar');
const configuration = JSON.parse(await readFile('package.json', 'utf8'));
const directory = process.argv[2] || 'dist';
let bundles = 0;
for (const entry of await readdir(directory, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  for (const relative of ['resources/app.asar', 'Agent Desk.app/Contents/Resources/app.asar']) {
    const bundle = path.join(directory, entry.name, relative);
    try { await access(bundle); } catch { continue; }
    assert.equal(JSON.parse(asar.extractFile(bundle, 'package.json')).version, configuration.version);
    for (const filename of configuration.build.files) {
      assert(asar.extractFile(bundle, filename).equals(await readFile(filename)), `${bundle}: ${filename} differs from source`);
    }
    bundles++;
    console.log(`Verified ${bundle}: version ${configuration.version}, ${configuration.build.files.length} application files match source.`);
  }
}
assert(bundles > 0, 'No packaged application found.');
