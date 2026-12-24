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
