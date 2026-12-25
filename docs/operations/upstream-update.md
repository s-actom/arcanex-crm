# Updating from the origin

For maintainers. Brings one origin release into the product as a proposal that a person reviews.
**Nothing ever enters the current or the main branch by itself.**

## Command

From the repository root, on the branch you want to update, with a clean tree:

```bash
bash scripts/upstream/update.sh . <origin-git-address> <tag>
```

It creates the branch `proposta/<tag>`. The step that merges the release is the committed
`scripts/upstream/bring.sh`. Settings live in `.atualizacao/config`. The report path is printed
at the end (`.git/atualizacao/relatorios/`). Python 3 is required. On macOS the step runs
without network and without writes outside its clone; elsewhere the report says `NOT APPLIED`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Clean proposal in `proposta/<tag>`. |
| 3 | A person has to decide: see the pending list in the report and `.atualizacao/pendentes.tsv`. |
| 10 | A tag seen before now points somewhere else. |
| 11 | The release is younger than `quarentena_horas`. |
| 12 | Repeated migration number or timestamp. |
| 13 | New public route, or the proxy matcher changed. |
| 14 | New install script, or a dependency that cannot be checked. |
| 15 | A licence file changed. |
| 16 | An origin address appeared in the result. |
| 20 | The step returned an invalid result. |
| 1 | The step failed; read the `.passo.log` next to the report. |
| 2 | Usage, configuration or internal error. |

After a brake, nothing is created. To accept a finding, read the code behind it, copy the line
the report offers into `.atualizacao/aceites.tsv`, add the reason, commit it and run again.

### A repeated migration (12)

An installation applies `supabase/baseline.sql`, never the files one by one, so a file name is a
label, not a key. Keep the name of whatever this product already published and rename the origin's
file on the way in: one expression in `paths` and the same one in `rules` (the text that quotes the
name), both in `manifest.json`. The brake reads those rules. See `migration-stamps`.

## After a proposal

1. Check out `proposta/<tag>`. Resolve `.atualizacao/pendentes.tsv`, if present, and delete it.
   With exit 3, also set `base_origem` in `.atualizacao/config` to the origin commit in the report.
2. Look at the diff of `scripts/upstream/counts.json`: a product-owned file that changed at the
   origin only shows there. Bring by hand what matters.
3. `pnpm install --frozen-lockfile --ignore-scripts`, then add the missing English sentences:
   `pnpm tsx scripts/i18n/lotes-para-traduzir.ts --idioma en --tamanho 400 --saida <empty folder>`.
4. `pnpm typecheck`, `pnpm lint`, the tests for what changed, and
   `bash tests/shell/upstream-bring.test.sh`.
5. Review, then merge with a merge commit. **No squash and no rebase**: the next update needs the
   vendor commit among the ancestors.

If `manifest.json` or `normalize.py` changes, adopt the current base with the new rules right
away, in its own commit:
`BASE_ORIGEM=<base> ORIGEM_COMMIT=<base> bash scripts/upstream/bring.sh . "<version> (new rules)"`.
