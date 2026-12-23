-- manifest: **Saving the pacing settings declares no activation date.** `channel_knobs.number_activated_at` becomes optional and loses its `now()` default; without it, every sender counts the number's age from the day the channel was created. Dates already stored are kept. Mirrored in the appendix of `supabase/baseline.sql`.

-- 9809_number_activation_date_is_optional
alter table public.channel_knobs alter column number_activated_at drop not null;
alter table public.channel_knobs alter column number_activated_at drop default;
