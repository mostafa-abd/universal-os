import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['dist/', 'desktop/node_modules/'] },
  js.configs.recommended,
  { files: ['shell/src/**/*.js'], languageOptions: { globals: globals.browser } },
  // PAGE and SAVED are filled in by the program that puts this script into the page.
  {
    files: ['system/src/host.js'],
    languageOptions: { globals: { ...globals.browser, PAGE: 'readonly', SAVED: 'readonly' } },
  },
  // The pages of the extension that the person adds to Chrome and Edge.
  {
    files: ['system/src/moving/put/*.js'],
    languageOptions: { globals: { ...globals.browser, chrome: 'readonly' } },
  },
  // The extension that hands links of web apps to the desktop.
  {
    files: ['image/config/includes.chroot/usr/share/universal-os/links/*.js'],
    languageOptions: { globals: { ...globals.browser, chrome: 'readonly' } },
  },
  // The helpers of image/test-desktop.py stand in front of it.
  {
    files: ['image/robot.js'],
    languageOptions: {
      globals: {
        ...globals.browser,
        act: 'readonly',
        all: 'readonly',
        middle: 'readonly',
        until: 'readonly',
        wait: 'readonly',
      },
    },
  },
  {
    files: ['scripts/**', 'tests/**', 'desktop/**', 'migration/**', 'stores/**', '*.config.js'],
    languageOptions: { globals: globals.node },
  },
  { files: ['**/*.cjs'], languageOptions: { sourceType: 'commonjs' } },
  {
    rules: {
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
];
