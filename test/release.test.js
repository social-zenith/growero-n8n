/** Checks on the workflow that publishes the package to npm. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/publish.yml'), 'utf8');

test('the job that can publish to npm installs none of the package\'s dependencies', () => {
  // Its id-token permission is enough to publish, and npm puts node_modules/.bin
  // first on the PATH of the build, so any installed package could run code there.
  assert.match(workflow, /id-token: write/);
  const commands = workflow.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
  const installs = commands.match(/\b(?:npm (?:install|i|ci|add|exec)|npx|yarn|pnpm)\b.*/g);
  assert.deepEqual(installs, ['npm install -g npm@11.18.0']);
});
