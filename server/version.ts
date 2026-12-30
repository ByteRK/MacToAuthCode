/**
 * Application version written into uploaded snapshot manifests.
 *
 * Kept as a constant so the value is identical in source, built `dist/` and SEA standalone
 * executables (the standalone package does not ship package.json). `tests/data-link-config.test.ts`
 * asserts it stays in sync with package.json.
 */
export const APP_VERSION = '2.4.0'
