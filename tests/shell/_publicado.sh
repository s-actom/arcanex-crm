# A new installation only runs a published version (porta_da_versao_publicada in
# _common.sh): a fixture tree has to stand for the checkout of a release. A tag on a
# detached HEAD is that choice; nothing is added to the index.
unset $(git rev-parse --local-env-vars)
arvore_publicada() {  # arvore_publicada <project dir>
  git init -q "$1" \
    && git -C "$1" -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m release \
    && git -C "$1" tag -f v1.0.0 >/dev/null \
    && git -C "$1" checkout -q --detach
}
