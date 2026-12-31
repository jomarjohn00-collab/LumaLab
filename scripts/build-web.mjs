// Builds the static web app into dist/ (used for GitHub Pages and as Capacitor's webDir).
// No bundler: the app is native ES modules + AudioWorklet modules, so the build copies src/, stamps the version and
// writes the service-worker asset list. Checks that every module import resolves so a broken path fails CI.
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const src = join(root, 'src'), dist = join(root, 'dist');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
rmSync(dist, { recursive: true, force: true }); mkdirSync(dist, { recursive: true });
cpSync(src, dist, { recursive: true });
const files = []; const walk = d => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : files.push(p); } }; walk(dist);
// verify relative imports
let bad = 0;
for (const f of files.filter(f => f.endsWith('.js'))) {
  const code = readFileSync(f, 'utf8');
  for (const m of code.matchAll(/(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|new URL\(\s*['"](\.[^'"]+)['"]\s*,\s*import\.meta\.url|importScripts\(\s*['"](\.[^'"]+)['"]|\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
    const spec = m[1] || m[2] || m[3] || m[4]; const target = resolve(dirname(f), spec);
    if (!existsSync(target)) { console.error(`✗ ${relative(dist, f)} -> ${spec} not found`); bad++; }
  }
}
if (bad) process.exit(1);
// 1.8.1 speed: minify every first-party JS / CSS file in place (module paths, exports and import specifiers are kept, so
// every module stays its own file and the app — and the browser tests that import single modules — work unchanged), and
// preload Home's whole static import graph so the browser fetches it in parallel instead of discovering it level by level
const minify = process.env.LUMALAB_NO_MINIFY !== '1';
let bytesIn = 0, bytesOut = 0;
if (minify) {
  const { transformSync } = await import('esbuild');
  for (const f of files) {
    const rel = relative(dist, f).split('\\').join('/');
    if (rel.startsWith('vendor/') || !(f.endsWith('.js') || f.endsWith('.css'))) continue;
    const code = readFileSync(f, 'utf8'); bytesIn += Buffer.byteLength(code);
    try {
      const out = transformSync(code, { loader: f.endsWith('.css') ? 'css' : 'js', minify: true, target: 'esnext', legalComments: 'none', charset: 'utf8' }).code;
      writeFileSync(f, out); bytesOut += Buffer.byteLength(out);
    } catch (e) { console.error(`✗ minify ${rel}: ${e.message}`); process.exit(1); }
  }
}
const graph = new Set();
const walkImports = f => {
  if (graph.has(f)) return; graph.add(f);
  const code = readFileSync(f, 'utf8');
  for (const m of code.matchAll(/(?:^|[;}\s])(?:import|export)\s*(?:[^'"()]*?from\s*)?['"](\.[^'"]+)['"]/g)) { const t = resolve(dirname(f), m[1]); if (existsSync(t) && t.endsWith('.js')) walkImports(t); }
};
walkImports(join(dist, 'js', 'main.js'));
const preload = [...graph].map(f => `  <link rel="modulepreload" href="${relative(dist, f).split('\\').join('/')}">`).join('\n');
const idx = join(dist, 'index.html');
writeFileSync(idx, readFileSync(idx, 'utf8').replace(/  <link rel="modulepreload" href="js\/main\.js">/, preload));
console.log(minify ? `Minified JS/CSS: ${Math.round(bytesIn / 1024)} KB → ${Math.round(bytesOut / 1024)} KB · modulepreload: ${graph.size} modules` : `Not minified (LUMALAB_NO_MINIFY=1) · modulepreload: ${graph.size} modules`);
// public runtime config from the environment (CI repository variables); refuses anything that looks like a secret key
const env = process.env, cfg = { SUPABASE_URL: env.SUPABASE_URL || '', SUPABASE_ANON_KEY: env.SUPABASE_ANON_KEY || '', AI_FUNCTION: env.AI_FUNCTION || 'ai-assistant', PUBLIC_URL: env.PUBLIC_URL || '' };
if (cfg.SUPABASE_URL && !/^https:\/\//.test(cfg.SUPABASE_URL)) { console.error('✗ SUPABASE_URL must start with https://'); process.exit(1); }
const jwtRole = k => { try { return JSON.parse(Buffer.from(k.split('.')[1] || '', 'base64url').toString()).role; } catch { return ''; } };
if (cfg.SUPABASE_ANON_KEY && (jwtRole(cfg.SUPABASE_ANON_KEY) === 'service_role' || /^sb_secret_/.test(cfg.SUPABASE_ANON_KEY))) { console.error('✗ Refusing to publish a service_role/secret key. Use the anon (publishable) key.'); process.exit(1); }
if (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY) writeFileSync(join(dist, 'config.js'), `// generated at build time from public variables\nwindow.LUMALAB_CONFIG = ${JSON.stringify(cfg)};\n`);
console.log(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY ? `Cloud config: ${cfg.SUPABASE_URL}` : 'No SUPABASE_URL/SUPABASE_ANON_KEY: building in Local mode');
const build = `${pkg.version}-${Date.now().toString(36)}`;
const assets = ['./', ...files.map(f => './' + relative(dist, f).split('\\').join('/')).filter(f => !f.endsWith('sw.js') && !f.endsWith('.txt'))];
writeFileSync(join(dist, 'sw.js'), readFileSync(join(dist, 'sw.js'), 'utf8').replace('__BUILD__', build).replace('__ASSETS__', JSON.stringify(assets)));
writeFileSync(join(dist, 'version.json'), JSON.stringify({ name: 'LumaLab', version: pkg.version, build }, null, 2));
writeFileSync(join(dist, '.nojekyll'), '');
console.log(`LumaLab ${pkg.version}: built ${files.length} files into dist/ (imports verified)`);
