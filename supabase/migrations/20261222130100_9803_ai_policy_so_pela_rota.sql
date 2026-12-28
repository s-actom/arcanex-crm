-- manifest: **The AI knowledge bucket is reached only through the routes.** The three session policies of `ai-policy` let a viewer upload and delete knowledge files; every route already uses the service role after checking `manager`.
--
-- Mirrored in `supabase/baseline.sql`, where the three `create policy` statements were replaced in place by these drops.

drop policy if exists "tenant_read_ai_policy"   on storage.objects;
drop policy if exists "tenant_write_ai_policy"  on storage.objects;
drop policy if exists "tenant_delete_ai_policy" on storage.objects;
