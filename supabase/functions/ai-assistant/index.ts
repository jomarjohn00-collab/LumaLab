// LumaLab Studio — optional AI music assistant (Supabase Edge Function, Deno).
// Deploy:  supabase functions deploy ai-assistant
// Secrets (server only, never in the app):  supabase secrets set AI_PROVIDER_URL=https://api.openai.com/v1/chat/completions AI_API_KEY=... AI_MODEL=gpt-4o-mini
// Any OpenAI-compatible chat-completions endpoint works. Requests must carry a signed-in user's JWT.
// 1.7.3: without AI_API_KEY / AI_PROVIDER_URL the function still answers through the free, no-key Pollinations endpoint
// (https://text.pollinations.ai/openai), so `supabase functions deploy ai-assistant` alone is enough to switch it on.
// Full steps: supabase/functions/ai-assistant/README.md
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const hits = new Map<string, number[]>();
const TASKS: Record<string, string> = {
  preset: 'Recommend a vocal effect chain/preset for this voice and genre, naming LumaLab effects and concrete settings.',
  mix: 'Give practical mixing suggestions (levels, panning, effects, balance) for this project.',
  eq: 'Recommend EQ moves (frequencies in Hz, gain in dB, Q) for the tracks described.',
  record: 'Give recording assistance: mic technique, input gain, room treatment, latency and monitoring tips for this setup.',
  master: 'Give mastering suggestions: target loudness (LUFS), true-peak ceiling, EQ, compression, stereo width, and which LumaLab mastering preset fits.',
  explain: 'Explain the named audio effect or term simply, what its parameters do, and typical vocal settings.',
  organize: 'Suggest how to organize this project: track names, colours, order, grouping and a session checklist.',
  free: 'Answer the user\'s music-production question.',
  help: 'Answer the user\'s question about how to use the LumaLab app, step by step.',
  // 1.6.6 Lyrics Assistant (studio Lyrics tab)
  lyrics: 'Help write song lyrics: suggest rhymes, next lines or rewrites exactly as asked, in the same language as the user\'s lyrics (English, Filipino or Taglish). Reply with the lyric lines only, no commentary.',
  // 1.6.5 LUMA FX AI: machine-readable chain; the app validates every type/param against its own catalogue
  fxchain: 'Design a LumaLab effect chain for the requested sound. Reply with ONLY minified JSON, no prose, shaped {"chain":[{"type":"<effect id>","params":{"<param>":<number|string>},"why":"<one sentence>"}],"notes":"<optional one sentence>"}. Use only effect ids and parameter names listed in context.effects, at most 8 effects, in signal-flow order (cleanup, pitch, EQ/dynamics, character, modulation, delay, reverb, limiter). If context.analysis exists it holds real measurements of the track (dBFS, Hz); use them, otherwise do not claim anything about the audio.',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
  const { data: { user } } = await sb.auth.getUser(); if (!user) return json({ error: 'Sign in required' }, 401);
  const key = Deno.env.get('AI_API_KEY') || '', url = Deno.env.get('AI_PROVIDER_URL') || (key ? '' : 'https://text.pollinations.ai/openai'), model = Deno.env.get('AI_MODEL') || (key ? 'gpt-4o-mini' : 'openai');
  let body: { ping?: boolean; task?: string; question?: unknown; context?: unknown }; try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  if (!url) return json({ error: 'Set AI_PROVIDER_URL together with AI_API_KEY (function secrets).' }, 503);
  if (body.ping) return json({ ok: true, model });
  const now = Date.now(), h = (hits.get(user.id) ?? []).filter(t => now - t < 60000); if (h.length >= 12) return json({ error: 'Rate limit: 12 requests per minute' }, 429); h.push(now); hits.set(user.id, h);
  const task = TASKS[String(body.task)] ? String(body.task) : 'free';
  const question = typeof body.question === 'string' ? body.question.slice(0, 800) : '';
  const context = JSON.stringify(body.context ?? {}).slice(0, task === 'fxchain' ? 12000 : 6000);
  const sys = 'You are the assistant inside LumaLab Studio, a mobile/desktop multitrack music studio (recording, AutoPitch, Pitch Correction, Studio/Hall/Plate reverb, Delay, Tape Echo, Chorus, Flanger, Phaser, 3-band and Graphic EQ, Compressor, De-Esser, Noise Gate, Distortion, Saturation, Stereo Widener, Limiter, Vocal Enhancer, Harmony; mastering presets Universal, Warm, Balanced, Vocal, Hip-Hop, Pop, R&B, Electronic, Acoustic). Be concise and concrete (numbers, settings, steps). Use short Markdown lists. Never claim you changed the project yourself.';
  let r: Response;
  try {
    r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify({ model, max_tokens: task === 'fxchain' ? 900 : 600, messages: [{ role: 'system', content: sys }, { role: 'user', content: `Task: ${TASKS[task]}\nProject: ${context}\nQuestion: ${question || '(none)'}` }] }), signal: AbortSignal.timeout(40000) });
  } catch { return json({ error: 'AI provider unreachable' }, 502); }
  if (!r.ok) return json({ error: `AI provider error (${r.status})` }, 502);
  const j = await r.json();
  return json({ reply: String(j.choices?.[0]?.message?.content ?? '').slice(0, 4000), model });
});
