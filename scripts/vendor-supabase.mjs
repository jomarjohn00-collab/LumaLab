// 1.7.6: bundles @supabase/supabase-js (pinned devDependency) into one browser ES module, src/vendor/supabase.js, so the
// app no longer loads it from a CDN at runtime (works offline / behind CDN blocks, no third-party code at runtime).
// Run after changing the supabase-js version:  node scripts/vendor-supabase.mjs
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
const v = JSON.parse(readFileSync(new URL('../node_modules/@supabase/supabase-js/package.json', import.meta.url), 'utf8')).version;
await build({
  stdin: { contents: "export { createClient } from '@supabase/supabase-js';", resolveDir: new URL('..', import.meta.url).pathname },
  bundle: true, format: 'esm', platform: 'browser', target: ['chrome91'], minify: true, legalComments: 'eof',
  outfile: new URL('../src/vendor/supabase.js', import.meta.url).pathname,
  banner: { js: `/* @supabase/supabase-js ${v} (MIT) — bundled by scripts/vendor-supabase.mjs */` },
});
console.log(`src/vendor/supabase.js: @supabase/supabase-js ${v}`);
