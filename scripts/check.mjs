import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
const roots = ['src', 'electron', 'renderer', 'test', 'scripts'];
let count = 0;
async function check(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = directory + '/' + entry.name;
    if (entry.isDirectory()) await check(file);
    else if (/\.(mjs|cjs|js)$/.test(entry.name)) {
      const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
      if (result.status !== 0) process.exit(1);
      count++;
    }
  }
}
for (const root of roots) await check(root);
console.log(count + ' JavaScript files passed syntax checking.');
