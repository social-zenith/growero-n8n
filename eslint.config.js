const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['dist/'] }, // a copy of the source, made by the build
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      // ES2022 is what Node 18, the oldest supported runtime, understands.
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: globals.node,
    },
  },
];
