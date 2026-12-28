# Internationalization and regional configuration

Status: current capability and gaps. This is not a claim that every country is
fully supported.

## Present

- **UI languages:** English (default), Portuguese (Brazil), Spanish. Turkish
  and Simplified Chinese catalogs exist but are still in construction and are
  not selectable.
- **Organization locale:** `organizations.locale`, resolved through the person →
  organization → product-default chain.
- **Currency:** `organizations.currency` (ISO-4217), used for deal values,
  forecasts and money fields. New installations historically default to `BRL`.
- **Time zone:** `organizations.timezone`; date and time presentation follows
  the organization configuration.
- **Date presentation:** date-fns locale mapping for English, Portuguese and
  Spanish; `Intl` BCP-47 tags come from the language registry.
- **Country and legal identity:** organization `country`, `legal_name`, tax
  identifier fields and DPO contact are stored per organization.
- **Language of conversation:** campaign/agent prompts can specify the language
  used with the contact; the product interface language is separate.
- **Pipelines:** per-pipeline vocabulary lets an operator rename lead/deal/won/
  lost for a vertical without changing the schema.

## Gaps

- Currency defaults to BRL for new organizations; there is no country-driven
  onboarding preset yet. Operators can change it in organization settings.
- The onboarding time zone still falls back to `America/Sao_Paulo`; a neutral
  default or browser-detected value is safer for international installs.
- Brazilian tax identifiers (CPF/CNPJ), CEP address handling and some phone
  normalization are first-class; European VAT identifiers, postal-code formats
  and international phone parsing are not yet validated end to end.
- No EU VAT invoice engine. Proposals, orders and billing records store amounts
  and currency, but tax calculation and invoice numbering remain operator
  responsibilities.
- Date locale is still hardcoded in a small number of modules; the date layer is
  the canonical path, and remaining call sites are tracked as debt.
- The English UI catalog is complete for the strings measured by the coverage
  guard. Server logs, some installer output and historical documentation remain
  Portuguese and are being migrated.
- Data residency is a deployment choice, not a per-tenant routing feature.

## Recommended operator configuration

1. Set the organization locale, currency, time zone and country in organization
   settings before inviting the team.
2. Configure address and tax fields to match the jurisdiction; do not reuse
   Brazilian identifiers for other countries.
3. Review the privacy policy, DPO contact and retention policy for the country
   of operation.
4. Keep the default English UI unless the team or customers require another
   language; the language is a per-user preference.

## Roadmap

- Country presets for onboarding: locale, currency, time zone, address format,
  tax-ID type and validation.
- International phone parsing and E.164 normalization with a country selector.
- EU VAT/tax fields and invoice numbering as an optional module.
- Complete date-locale migration and remove hardcoded `ptBR` call sites.
- Translate operator documentation and installer output to English.
