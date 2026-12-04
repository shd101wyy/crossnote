/** @type {import('jest').Config} */
module.exports = {
  collectCoverage: true,
  collectCoverageFrom: ['src/**/*.{ts,tsx,js}'],
  // V8 does not rewrite the sources, as istanbul does: the tests of the
  // exports run the text of a function of the page in a context of their own,
  // which the counters of istanbul would break.
  coverageProvider: 'v8',
  moduleFileExtensions: ['ts', 'tsx', 'js'],
  transform: {
    '\\.m?[tj]sx?$': ['babel-jest', { configFile: './babel-jest.config.js' }],
  },
  transformIgnorePatterns: ['/node_modules/'],
  roots: ['test'],
  testMatch: ['**/?(*.)(spec|test).(j|t)s?(x)'],
  // Browser tests under test/browser run with Playwright (`pnpm test:browser`),
  // not jest — they need a real Chromium to exercise MathJax typesetting.
  testPathIgnorePatterns: ['/node_modules/', '/test/browser/'],
  testEnvironment: 'node',
  // The folder of the temp files of a run, made before and removed after it.
  globalSetup: '<rootDir>/jest.global-setup.js',
  globalTeardown: '<rootDir>/jest.global-teardown.js',
};
