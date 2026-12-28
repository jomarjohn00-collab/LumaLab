# ai-assistant Edge Function

LumaLab's AI assistant works **without** this function (1.7.3): the app answers with the user's own API key, the free
public AI endpoint, or its offline help. Deploy the function when you want every signed-in user to use one server-side
model (your key stays on the server).

## Deploy (one time)

You need the [Supabase CLI](https://supabase.com/docs/guides/cli) and a **personal access token** from
https://supabase.com/dashboard/account/tokens.

```bash
npm i -g supabase                       # or: brew install supabase/tap/supabase
supabase login                          # paste the access token
supabase link --project-ref dtezwxabmcxgxwewtvqj
supabase functions deploy ai-assistant  # from the repository root
```

That's enough: with no secrets set, the function uses the free Pollinations endpoint. To use your own model:

```bash
supabase secrets set AI_PROVIDER_URL=https://openrouter.ai/api/v1/chat/completions AI_API_KEY=sk-or-... AI_MODEL=openrouter/auto
# or OpenAI: AI_PROVIDER_URL=https://api.openai.com/v1/chat/completions AI_API_KEY=sk-... AI_MODEL=gpt-4o-mini
```

Check it: in the app open **AI music assistant** while signed in — the status line says "Connected · Server assistant".

From GitHub Actions instead of a laptop: add a repository secret `SUPABASE_ACCESS_TOKEN` and run
`npx supabase functions deploy ai-assistant --project-ref dtezwxabmcxgxwewtvqj` in a workflow step.
