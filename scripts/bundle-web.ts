import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';

const rootDir = resolve(import.meta.dir, '..');
const distDir = join(rootDir, 'dist');
const androidWebAssetsDir = join(
  rootDir,
  'modules',
  'local-server',
  'android',
  'src',
  'main',
  'assets',
  'web'
);
const blobsDir = join(androidWebAssetsDir, 'blobs');

console.log('[bundle-web] Exporting Expo Web static bundle using Bun...');
const proc = Bun.spawnSync(['bunx', 'expo', 'export', '--platform', 'web'], {
  cwd: rootDir,
  stdout: 'inherit',
  stderr: 'inherit',
});

if (proc.exitCode !== 0) {
  console.error(`[bundle-web] Expo web export failed with exit code ${proc.exitCode}`);
  process.exit(proc.exitCode);
}

if (!existsSync(distDir)) {
  console.error('[bundle-web] dist/ directory not found after export');
  process.exit(1);
}

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectFiles(full));
    } else {
      out.push(full);
    }
  }
  return out.sort();
}

const allDistFiles = collectFiles(distDir);
const htmlFiles = allDistFiles.filter((file) => file.endsWith('.html'));
for (const htmlFile of htmlFiles) {
  const contents = readFileSync(htmlFile, 'utf8');
  if (/<(script|link)[^>]+(src|href)=["']https?:\/\//i.test(contents)) {
    console.error(`[bundle-web] Offline audit failed: external URL found in ${htmlFile}`);
    process.exit(1);
  }
}

// Package files using neutral names (`blobs/f0`, `blobs/f1`, ...) + `manifest.json`
// so Android AAPT2 never strips `_`-prefixed directories/files like `_expo/` or `__common-*.js`.
rmSync(androidWebAssetsDir, { recursive: true, force: true });
mkdirSync(blobsDir, { recursive: true });

const manifest: Record<string, string> = {};
allDistFiles.forEach((fullPath, index) => {
  const webPath = relative(distDir, fullPath).replaceAll('\\', '/');
  const extMatch = /\.([A-Za-z0-9]+)$/.exec(webPath);
  const safeBlobName = extMatch ? `f${index}.${extMatch[1]}` : `f${index}.bin`;
  copyFileSync(fullPath, join(blobsDir, safeBlobName));
  manifest[webPath] = `blobs/${safeBlobName}`;
});

if (!manifest['index.html']) {
  console.error('[bundle-web] Missing index.html in exported bundle');
  process.exit(1);
}
if (!Object.keys(manifest).some((p) => p.endsWith('.js'))) {
  console.error('[bundle-web] Missing JS bundles in exported bundle');
  process.exit(1);
}

writeFileSync(join(androidWebAssetsDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
console.log(
  `[bundle-web] Bundled ${allDistFiles.length} offline Expo Web assets -> ${androidWebAssetsDir}/manifest.json`
);
