import { fileURLToPath, URL } from 'node:url'
import { mkdirSync, readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// esbuild spills transform inputs over 1 MB into os.tmpdir(); on some Windows setups deleting
// those files from the user Temp directory fails with "Access is denied". Keep Vite/esbuild's
// temporary files inside the gitignored .tmp/ directory so yarn dev/build work without changing
// the system-wide TEMP environment.
const tempDir = fileURLToPath(new URL('./.tmp/vite', import.meta.url))
mkdirSync(tempDir, { recursive: true })
process.env.TEMP = tempDir
process.env.TMP = tempDir
if (process.platform !== 'win32') process.env.TMPDIR = tempDir

const packageInfo=JSON.parse(readFileSync(fileURLToPath(new URL('./package.json',import.meta.url)),'utf8')) as {version:string}
const buildTime=new Date().toISOString()

export default defineConfig({
  root: 'web',
  plugins: [vue()],
  resolve: { alias: { '@': fileURLToPath(new URL('./web', import.meta.url)), '@shared': fileURLToPath(new URL('./shared', import.meta.url)) } },
  define:{__APP_VERSION__:JSON.stringify(packageInfo.version),__BUILD_TIME__:JSON.stringify(buildTime)},
  // Element Plus forms and tables share one vendor chunk. It is served locally on the LAN,
  // so 1.2 MB is an appropriate warning threshold while route views remain lazy-loaded.
  build: { outDir: '../dist/public', emptyOutDir: true, chunkSizeWarningLimit: 1200 },
})
