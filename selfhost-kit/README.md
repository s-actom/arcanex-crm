# Self-host kit — Arcanex CRM

This directory installs and operates Arcanex CRM on a Linux server with Docker.
The kit works on AMD64 and ARM64 and is not tied to a hosting provider.

> Prerequisites: a Linux server (Ubuntu 22.04/24.04 recommended), Docker with the
> Compose plugin, git, curl, openssl, a public domain, and either a Supabase
> project or a same-server Supabase deployment. Minimum 2 vCPU / 4 GB RAM;
> 8 GB RAM and 40+ GB disk are recommended for production.

## First install

From the repository root on the server:

```bash
bash selfhost-kit/install.sh
```

The installer asks where you will use the CRM:

1. **On this computer.** No domain and no Supabase account. The CRM answers only
   on `http://crm.localhost:3090`. `bash selfhost-kit/install.sh --local` goes
   straight here, and `CRM_LOCAL_PORT` changes the port.
2. **On a server with your domain.** Supabase runs on the same server and Caddy
   obtains the HTTPS certificate.
3. **With an existing Supabase project** and a domain.

It then asks only for values it cannot discover, generates secrets, writes
`.env`, starts the stack, and verifies health. On macOS and Windows use
`mac.sh` and `windows.ps1` in this directory: [On your own
computer](../README.md#on-your-own-computer).

Docker Hub limits anonymous downloads to 100 per hour for each internet
connection. If the installer reports that limit, wait an hour or run
`docker login` with a free account, then run the same command again.

### Non-interactive install

```bash
cp .env.selfhost.example .env
# edit .env
bash selfhost-kit/install.sh --yes
```

Never commit `.env`, dumps, credentials or customer data.

### Omit the host-side clone

An already installed server can pull the published images directly. Use a
versioned tag, not a floating tag:

```bash
docker compose -f docker-compose.prod.yml --env-file .env pull
docker compose -f docker-compose.prod.yml --env-file .env up -d
```

## Server that already has a reverse proxy

If the server already uses ports 80/443 (Hostinger, Coolify, Dokploy, CapRover,
Traefik, nginx-proxy-manager), pass the matching overlay together with the base
compose file:

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.traefik.yml --env-file .env up -d app
```

Omitting the overlay recreates the container without routing labels; the host
proxy then returns 404 even though the container is healthy. Check that
`https://<domain>/` returns 200 and `https://<domain>/app` returns 307.

For a server behind NAT, use the Cloudflare tunnel overlay instead:

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.cloudflared.yml --env-file .env up -d
```

## Supabase

Two supported paths:

1. **Hosted Supabase project** — create a project, enable the required
   extensions (`vector`, `citext`, `pg_trgm`, `pgcrypto`, `uuid-ossp`) and use
   the session pooler connection string. The installer validates the connection.
2. **Supabase on the same server** — `selfhost-kit/install-single-server.sh`
   provisions the database and the application stack. This path needs more RAM
   and disk and is intended for new installations only.

Apply `supabase/baseline.sql`, not the historical migration chain. The baseline
is the supported fresh-install artifact.

## Operations

| Script | Purpose |
|---|---|
| `install.sh` | Install or reconfigure the stack |
| `update.sh` | Back up, pull a versioned release, re-apply the baseline, verify health, roll back on failure |
| `backup.sh` | Database dump, WhatsApp session snapshot and attachments |
| `restore.sh` | Restore a backup into an empty database |
| `healthcheck.sh` | Diagnose the running stack |
| `diagnostico.sh` | Collect diagnostics for support |
| `agent.sh` | Host-side update/heartbeat agent used by the update screen |
| `change-email.sh` | Change the owner's login e-mail |
| `reset-mfa.sh` | Reset MFA for the owner account |
| `start.sh` | Interactive pre-install guidance |
| `uninstall-docker.sh` | Remove only this Compose project's containers, volumes and networks |

Updates require a published image for the target architecture. The update path
backs up the database before touching it, checks that policy/isolation objects
survived, and restores the previous image if health checks fail. A failed
database update is **not** automatically rolled back; restore from the backup if
the post-check fails.

## Disk, retention and images

Backups are kept per destination by count (`BACKUP_KEEP`, default 14). The
update script prunes old images but never removes volumes or unrelated Docker
resources. Run `df -h` before an update on a small disk.

## Security notes

- Backups are written with owner-only permissions but are **not encrypted** by
  default. Protect the host and copy backups to storage you control.
- Telemetry is disabled unless the operator configures their own Sentry DSN.
- Keep `INTERNAL_SECRET`, Supabase service credentials and AI keys out of
  shell history, issues and logs.
- Verify that `https://<domain>/app` returns 307 after every deploy; a 200 for `/`
  alone does not prove the application is behind the proxy.

## Support

Use GitHub Discussions for installation questions and the issue tracker for
reproducible defects. Report security issues privately through GitHub Security
Advisories; see [`../SECURITY.md`](../SECURITY.md).


## Custom Caddy sites

The Caddy container imports every file in `caddy-sites/`. To add a site without
editing a versioned file:

```bash
cat > caddy-sites/example.caddy <<'CADDY'
example.com {
  reverse_proxy app:3000
}
CADDY
docker compose -f docker-compose.prod.yml exec caddy caddy validate --config /etc/caddy/Caddyfile
docker compose -f docker-compose.prod.yml exec caddy caddy reload --config /etc/caddy/Caddyfile
```

Attach the extra service to the Compose network named
`<nome-do-projeto>_caddy-sites` so the Caddy container can resolve it. Do not
attach it to the CRM's internal network and do not publish a second port for the
application: the Caddy proxy is the only public HTTP entry point.

## Supabase TLS certificate

<<<<<<< HEAD
If your Supabase project presents a private or self-signed CA, set
`SUPABASE_SSL_ROOT_CERT` in `.env` to the path of the CA file on the host
(for example `/root/certs/prod-ca-2021.crt`). The installer and update scripts
pass that file to PostgreSQL and to the Supabase clients; without it, the
database probe fails with a certificate-verification error instead of a
password error. Keep the CA outside the checkout and make it readable by the
operator only.
=======
**No single-server (`install-single-server.sh`, banco na mesma VPS) a detecção não roda.**
Ele grava `REVERSE_PROXY=caddy` no `.env` a menos que a variável venha no ambiente, e então
chama o `install.sh --yes` com a escolha já feita. Sem declarar nada, o Caddy do kit sobe e
briga pelas portas 80/443 com o Traefik da hospedagem. Declare no próprio comando, antes de
rodar — escrever só no `.env` não basta, porque o single-server o regrava:

- `REVERSE_PROXY=traefik`: quem publica o site é o Traefik da hospedagem;
- `TRAEFIK_NETWORK=<rede do proxy>`: com Traefik em rede Docker própria (Coolify, Dokploy),
  é a rede onde ele alcança as APIs do banco. Confira o nome com `docker network ls`. Com
  Traefik em `--network host` (Hostinger), deixe de fora.

O exemplo completo, com a porta do banco (`API_GW_HTTP_PORT`) e os nomes das portas do proxy,
está em docs/saas/coolify.md.
O single-server recusa `REVERSE_PROXY=cloudflared`: as APIs do Supabase dependem do Caddy, e
o Cloudflare Tunnel só serve com o banco no Supabase Cloud.

## Scripts do kit

| Script | Função |
|---|---|
| `install.sh` | Instala tudo (idempotente) |
| `update.sh` | Atualiza pra versão nova |
| `backup.sh` | Backup do banco + sessões WhatsApp (`--podar` aplica só a retenção) |
| `restore.sh` | Restaura um backup |
| `reset-password.sh` | Redefine senha de um usuário |
| `reset-mfa.sh` | Remove o MFA de um usuário travado |
| `change-email.sh` | Troca o e-mail de login de um usuário (o dono que nasceu como `admin@<domínio>`) |
| `healthcheck.sh` | Diagnóstico dos serviços |
| `preflight-upgrade.sh` | Sonda uma release numérica de um kit novo antes de usar o updater antigo |

No ARM64, o instalador e o updater recusam antecipadamente uma release cujas quatro
imagens do CRM ou a WAHA efetiva não tenham variante nativa. No single-server,
também sondam as imagens fixadas do Supabase. O pré-voo não prova chamada de voz,
entrega WhatsApp ou restauração de dados: essas jornadas exigem teste real.

## Espaço em disco, retenção e imagens antigas

O `update.sh` **confere o espaço livre antes de qualquer escrita** e recusa a atualização
quando a conta não fecha — nada é parado, nada é baixado, a versão atual segue no ar, e o
`agent.sh` lê o código de saída como "esta atualização nunca começou". O mínimo é o maior
entre:

- `ARCANEX_ESPACO_MINIMO_MB` (piso, padrão **1024** — só decide quando não há como medir as imagens);
- o tamanho das imagens em uso **mais** o do último backup, com 20% de folga.

A mensagem da recusa traz os dois números e o que libera espaço sem apagar dado. Três
ajustes no `.env` mudam o comportamento:

| Variável | Padrão | Para quê |
|---|---|---|
| `ARCANEX_ESPACO_MINIMO_MB` | `1024` | piso, em MB, quando o tamanho das imagens não pode ser medido |
| `BACKUP_KEEP` | `14` | quantos backups **por tipo** (db, waha, storage) a retenção guarda |
| `ARCANEX_PODA_IMAGENS` | `1` | `0` desliga a poda ao fim da atualização |

Depois de uma atualização **saudável**, o `update.sh` roda uma poda conservadora:
`docker image prune -f` com `--filter dangling=true --filter until=168h` (só camadas sem
tag com mais de 7 dias) e, uma a uma, as versões antigas das imagens **deste** produto —
nunca a versão atual, nunca a da volta (`.arcanex-env-antes-do-update`), nunca uma imagem
que um contêiner usa, nunca canal móvel (`stable`) e nunca imagem de terceiros. Falha da
poda é aviso: a atualização já está concluída.

O que continua sendo do **operador**, e o kit não faz por conta própria:

- `docker image prune -a` (leva embora a imagem da versão anterior, que é a volta) e
  `docker system prune --volumes` (apaga o volume com a sessão do WhatsApp e o banco);
- escolher retenção por **tamanho** e mandar cópia para fora da VPS (S3 ou outra máquina);
- aumentar o disco. O passo a passo está em
  [docs/runbooks/remediar-worker-congelado.md](../docs/runbooks/remediar-worker-congelado.md).

> ⚠️ **Restaurar um backup: o `restore.sh` só restaura num banco VAZIO.** O dump do
> `backup.sh` sai com `--no-owner --no-privileges` e **sem `--clean`**: ele não tem `DROP` nem
> `TRUNCATE`, e os `CREATE TABLE` não têm `IF NOT EXISTS`. Antes de pedir a confirmação, o
> `restore.sh` conta as tabelas de `public` e, se o banco já tem as tabelas do sistema, **para
> com mensagem própria** — nada é alterado e o `psql` nem é chamado. Ou seja: hoje ele **não**
> volta o backup por cima da instalação que está em uso (isso está em aberto na issue #2120).
>
> Antes de restaurar, o kit verifica a integridade do `.sql.gz` e dos snapshots `.tgz`
> presentes que usará (WhatsApp e, no single-server, Storage). Se algum estiver corrompido
> ou cortado, para antes de alterar banco ou volumes. Essa conferência não garante que a
> escrita vá funcionar: se a extração falhar depois, o comando sai com erro e informa que
> o banco já foi restaurado. Confira o destino antes de reiniciar; repetir o script não
> restaura por cima do banco populado. Snapshots ausentes continuam opcionais.
>
> **O sistema fica desligado durante a restauração.** O app, o worker, o scheduler e a API do
> banco param antes da carga. Depois dos dados, o `restore.sh` **reaplica o
> `supabase/baseline.sql`**, que declara as regras de acesso do banco, confere essas regras,
> religa o que estava no ar e só então mostra "✓ banco restaurado". Leva alguns minutos. Se a
> conferência falhar, as sessões e os anexos voltam mesmo assim, o comando sai com erro, tudo
> continua desligado e a tela mostra o `update.sh --force` que confere de novo e liga o sistema
> sozinho. Não ligue nada à mão antes disso. Use a versão do kit do backup ou uma mais nova,
> nunca uma mais antiga.
>
> **Enquanto a conferência não fecha**, os instaladores e a ida para uma versão que não a conhece
> param antes de mudar qualquer coisa e mostram como concluir. A restauração e a atualização usam o
> mesmo cadeado: se uma está em andamento, a outra sai sem fazer nada. Se você desistir e apontar o
> `.env` para outro banco, o CRM volta e a API do banco que não terminou segue desligada, também nas
> atualizações seguintes, até a conferência fechar nele.
>
> **Supabase na nuvem: desligue a Data API antes.** Ela não roda no seu servidor, e o script não
> tem como desligá-la. No painel do Supabase do projeto que vai receber o backup, procure por
> "Data API" nas configurações, desligue-a e só então confirme a restauração (que funciona com ela
> desligada). Ligue de novo, com o schema `public` exposto, quando aparecer "✓ banco restaurado"
> ou, se o script pedir o `update.sh --force`, "✓ banco atualizado".
>
> O caminho que funciona hoje é restaurar num **projeto Supabase novo, em que o instalador
> ainda não rodou** (o instalador cria as tabelas, e aí o restore recusa), e depois apontar a
> instalação para esse projeto — trocando no `.env` a conexão e as chaves do Supabase pelas do
> projeto novo. Medimos a parte do restore num Supabase recém-criado (`rc=0`, 110 tabelas); a
> troca do `.env` não foi medida. Se não tiver segurança para fazer essa troca, ou se o seu
> Supabase roda no próprio servidor (single-server, onde não há projeto novo para criar),
> **peça ajuda antes**.
>
> O `psql` roda **sem** `-v ON_ERROR_STOP=1 --single-transaction`. Essas flags faziam o
> restore falhar também em **banco vazio**: o dump traz os schemas internos (`auth`,
> `storage`, `realtime`, `vault`) e extensões como `pg_net`, que já existem num Supabase
> novo — medido em Supabase novo, Postgres 17 puro e database nova, as três deram `rc=3` e
> 0 tabelas; sem elas, nos dois primeiros, o mesmo dump entrou com `rc=0` e 110 tabelas. Sem a
> transação única não há rollback: em falha fatal do `psql`, confira o estado do banco antes
> de repetir. (Gerar o dump com `--clean --if-exists` mudaria o formato dele — decisão do
> mantenedor, issue #2120.)

## Trocar o e-mail de login do dono

No single-server o instalador cria o dono como `admin@<seu-domínio>` — um endereço que ele
mesmo inventa, e que quase nunca é uma caixa de verdade. Enquanto o login for esse
endereço, "esqueci minha senha" e os avisos por e-mail não chegam a ninguém. Para trocar,
no terminal da VPS, na raiz do repositório:

```bash
bash selfhost-kit/change-email.sh admin@seudominio.com.br dono@empresa.com.br
```

- O primeiro argumento é o e-mail de login de **hoje**, o segundo é o endereço de verdade.
  O script procura a conta pelo endereço atual (se não achar, para sem alterar nada) e
  chama a API admin do Supabase com `email_confirm: true`. Só diz "login trocado" com
  resposta 2xx: erro do Supabase (endereço já usado por outra pessoa, por exemplo) sai
  como erro e **nada** é alterado.
- `email_confirm: true` é o que faz a troca valer na hora. Sem ele o Supabase mandaria a
  confirmação para o endereço novo e, numa instalação sem SMTP (o estado de um primeiro
  deploy), a troca ficaria pendente para sempre.
- **A senha não muda**: o dono continua entrando com a mesma senha, no endereço novo. Se a
  senha também se perdeu, `bash selfhost-kit/reset-password.sh <novo>`.
- **O endereço antigo deixa de valer como login.** A caixa dele não recebe mais
  recuperação de senha nem os avisos que o CRM manda para o endereço do login — os avisos
  por e-mail passam a ir para o endereço novo. Convites já enviados para o endereço antigo
  continuam amarrados a ele (o convite é para quem controla aquela caixa).
- Se `.runtime/admin-credentials` e o `OWNER_EMAIL` do `.env` guardavam o endereço antigo,
  o script atualiza os dois — é deles que a tela final da instalação e o suporte leem o
  login.

Serve para qualquer usuário da instalação, não só o dono. Não precisa de SMTP: quem
confirma a troca é você, com a `SUPABASE_SERVICE_ROLE_KEY` do `.env`, pelo terminal do
servidor.

## Publicar outro serviço no mesmo VPS (issue #2724)

Uma wiki, uma landing page, um n8n no mesmo servidor em que o CRM já roda: **não edite o `Caddyfile`**. Os dois arquivos (o da variante normal e o `Caddyfile.single-server`) terminam com um ponto de extensão, e os dois composes montam a mesma pasta local:

```yaml
- ./caddy-sites:/etc/caddy/sites:ro
```

O caminho do `import` e o alvo do bind mount são o mesmo — e a régua `tests/unit/ponto-de-extensao-do-caddy.test.ts` reprova qualquer um dos dois que mude sozinho, porque se divergirem o Caddy continua validando e só avisa no log (aí o arquivo existe, o subdomínio não responde e ninguém explica).

Como fazer:

1. Crie `caddy-sites/<nome>.caddy` na raiz do clone (um arquivo novo — **não** edite o `caddy-sites/README.caddy`, que é versionado e alterado trava a atualização):

   ```
   base.exemplo.com.br {
   	encode gzip
   	reverse_proxy wiki:80
   }
   ```

2. Suba o serviço extra na rede `caddy-sites` do stack, para o nome `wiki` resolver dentro do contêiner do Caddy: `docker run --network <nome-do-projeto>_caddy-sites --memory 512m ...` (`docker network ls | grep caddy-sites` mostra o nome da rede). Essa rede existe só entre o Caddy e os serviços extras; **não** use a `_internal`, que é a dos serviços internos do CRM. O `--memory` não é decoração: sem teto o serviço novo derruba o CRM junto.

3. Confira e recarregue o proxy, **sem reiniciá-lo**:

   ```bash
   docker compose -f docker-compose.prod.yml exec caddy caddy validate --config /etc/caddy/Caddyfile
   docker compose -f docker-compose.prod.yml exec caddy caddy reload --config /etc/caddy/Caddyfile
   # single-server: acrescente -f docker-compose.single-server.yml
   ```

   Não use `restart caddy`: com um arquivo errado o Caddy reiniciado não sobe, e o CRM sai do ar junto. O `reload` recusa o arquivo errado, diz a linha e mantém no ar o que já estava.

A pasta `caddy-sites/` está no `.gitignore` (só o `README.caddy` é versionado, para a pasta existir no clone novo e o glob do `import` nunca ficar vazio). Seus arquivos não aparecem em `git status`, não entram em `git diff` e **não atrapalham o `update.sh`** — ele troca de versão com `git checkout <tag>` e não toca nesta pasta. HTTPS automático, emissão de certificado e gzip vêm de graça, com o mesmo `ACME_EMAIL` do CRM.

Na atualização, o `update.sh` confere a configuração do proxy (esta pasta inclusive) **antes** de recriá-lo. Se a conferência recusar um arquivo seu, o proxy antigo continua no ar, o CRM segue respondendo e a saída da atualização mostra o motivo, citando `caddy-sites/`.

## Automações e webhooks

O `install.sh` (e o `update.sh`, a cada atualização) já ativa sozinho um cron que roda todo minuto e "puxa" a fila de eventos pendentes (`/api/v1/cron/event-log-drain`) — é isso que faz uma automação disparar de verdade no seu servidor (ex.: enviar uma mensagem de WhatsApp quando um pedido muda de status). **Sem esse cron, as automações ficam paradas na fila e nunca rodam** — é um requisito, não um extra.

Rodar de novo o `install.sh`/`update.sh` não duplica a linha do cron (ele mesmo substitui a antiga). Na 1ª vez que o cron é ativado numa instalação que já existia há um tempo, o script também limpa eventos pendentes com mais de 7 dias (marcando como concluídos, sem apagar histórico) — assim o primeiro drain não sai disparando efeitos atrasados de semanas atrás.

Pra testar na mão, rode no próprio VPS (usa o `INTERNAL_SECRET` do seu `.env`):

```bash
source .env && curl -s -H "Authorization: Bearer ${INTERNAL_SECRET}" "${NEXT_PUBLIC_APP_URL}/api/v1/cron/event-log-drain"
```

Resposta esperada: `{"data":{"scanned":N,...}}` (N pode ser 0 se não houver eventos na fila — o importante é receber esse formato, não um erro de autenticação ou de conexão).

## CA do Supabase e TLS verificado (issue #829)

Quem exige verificação TLS (`sslmode=verify-full`, Node com `rejectUnauthorized: true`) falha com
`SELF_SIGNED_CERT_IN_CHAIN` na conexão com o pooler do Supabase: a cadeia dele não está na trust
store padrão do servidor. A correção **nunca é desligar a verificação** — é declarar a CA oficial
com UMA chave no `.env`:

```bash
mkdir -p /root/certs
curl -fsSL -o /root/certs/prod-ca-2021.crt \
  https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
```

```bash
# no .env do projeto
SUPABASE_SSL_ROOT_CERT=/root/certs/prod-ca-2021.crt
```

O valor é o caminho **desta máquina (host)**, fora do checkout. Com a chave declarada e o arquivo
existindo, o kit entrega a mesma CA aos três consumidores da issue:

| consumidor | como recebe |
|---|---|
| runtime (`app`, `worker`, `scheduler`) | overlay `docker-compose.supabase-ca.yml` — volume `:ro` + `NODE_EXTRA_CA_CERTS`; o `dc()` do kit só acrescenta o overlay com a CA pronta |
| clientes Postgres efêmeros (`docker run postgres:17-alpine psql`, `pg_dump`, baseline, backup/restore) | `pg_container()` monta o arquivo `:ro` e exporta `PGSSLROOTCERT` |
| diagnóstico | `healthcheck.sh` roda `select 1` com `sslmode=verify-full` + `sslrootcert` |

Confira com o diagnóstico do kit:

```bash
bash selfhost-kit/healthcheck.sh
# com a CA:  ✓ TLS do banco verificado (sslmode=verify-full com a CA de SUPABASE_SSL_ROOT_CERT)
# sem ela:   (opcional) SUPABASE_SSL_ROOT_CERT não declarada no .env — nada a verificar.
```

Idempotente (pode rodar quantas vezes quiser), sem segredo em log (o kit nunca imprime a connection
string), e a verificação de cadeia e de hostname continua ligada nos dois sentidos. A instalação que
não declara a chave continua com o comportamento de antes; o healthcheck só mostra uma linha
informativa, e no single-server diz que o passo não se aplica.

Um efeito para quem **declara** a CA: na libpq, `PGSSLROOTCERT` apontando para um arquivo que existe
faz `sslmode=require` se comportar como `verify-ca`. Nos psql do kit (instalação, atualização,
backup), uma connection string com `require` passa a verificar a cadeia — e uma CA errada faz esses
comandos falharem fechado. Sem `sslmode` na string, vale o padrão da libpq (`prefer`), que não
verifica certificado — e isso não muda.

## Suporte

Problemas comuns e como resolver estão no `CLAUDE.md` (seção "Quando der problema").
>>>>>>> 2b3c29c9ea92f904ec519fc3af961f3742642ec8
