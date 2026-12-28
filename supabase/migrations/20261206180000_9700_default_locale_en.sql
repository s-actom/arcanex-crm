-- manifest: **The default locale for a new organization is English.** The product default is English; Brazilian and Spanish organizations still choose their locale during onboarding or in settings. The column default only affects rows created without an explicit locale, so existing organizations are untouched. Additive and idempotent; mirrored in the baseline appendix.
alter table if exists public.organizations
  alter column locale set default 'en';
