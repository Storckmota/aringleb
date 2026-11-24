# Entrega do CMS — roteiro da sessão única na Netlify

Objetivo: fazer **numa única sessão** tudo o que depende da conta Netlify da
cliente, sem pedir acesso de novo. Tudo o que não depende dela já está pronto
(parte 0) ou vai numa só mensagem antes da sessão (partes 1 e 2).

Regras que valem do começo ao fim:

- O site aprovado em aringleb.com é a fonte de verdade. Nada é publicado sem
  passar pelas verificações abaixo.
- DNS, domínio, plano e cobrança da Netlify **não são alterados**.
- Segredos (build hook, `UPLOAD_SECRET`) vão direto para o terminal. Nunca em
  chat, e-mail ou Git.
- O e-mail da cliente só aparece na linha de comando do convite (parte 4),
  nunca no repositório (que é **público**: `Storckmota/aringleb`).

---

## 0. O que já está pronto (24/11/2026)

### Recursos na Cloudflare

Conta `c00993223f95edf7457f0215b9cff4c2`, a mesma do desenvolvimento, fixada
no `wrangler.toml` nas duas seções. Produção e desenvolvimento não compartilham
nada.

| Recurso | Produção | Desenvolvimento (inalterado) |
|---|---|---|
| Worker | `aringleb-cms`. Só em workers.dev, sem rotas e sem DNS: https://aringleb-cms.aringleb-cms.workers.dev | `aringleb-cms-dev` |
| Versão no ar | `b3aba7aa-2e4f-44b1-9ff0-4754de953d5d` (commit `ef16aa8` + segredo) | `d8fd52a1-…` |
| D1 | `aringleb-cms`, id `ae395745-7a85-4764-b3ba-c1c7d68d45af`, região ENAM. Migrações 0001 e 0002 aplicadas | `aringleb-cms-db-dev` |
| R2 | `aringleb-cms-media` (ENAM), vazio | `aringleb-cms-media-dev` |
| Variáveis | `SITE_URL=https://aringleb.com/`, `ALLOWED_ORIGINS=https://aringleb.com`, `MEDIA_QUOTA_MB=8000`. **Sem** `CMS_ENV` e **sem** `PASSWORD_LOGIN` | `CMS_ENV=development` |
| Segredos | `UPLOAD_SECRET`. O `DEPLOY_HOOK_URL` **falta de propósito** (vai no S8) | `UPLOAD_SECRET` |
| Conteúdo | 7 páginas (rev 1) e a publicação #1, "Migrated from production" | dados de teste |
| Usuários | **nenhum ativo**. `prod-smoke@example.test` está desativado, sem sessões e sem convite válido | só de teste |

### O que foi comprovado em produção (24/11)

- **Paridade:** aringleb.com hoje é **byte a byte** igual ao snapshot de 23/11
  (`npm run check:live`). O conteúdo do seed é igual ao snapshot
  (`cms:migrate --check`). O site gerado a partir do Worker de produção dá as
  6 páginas idênticas à produção (`check:parity`) e os mesmos bundles.
- **Build igual ao da Netlify:** um clone limpo com finais de linha LF e só o
  `npm ci` da raiz (como a Netlify faz) gerou um `dist/` byte a byte igual. Ele
  inclui o proxy `/api/*` e `/media/*` para o Worker e a CSP estrita em
  `/admin/*`.
- **Proteção:** os endpoints de edição respondem 401 sem sessão. O login por
  senha está desligado (403). O CORS só aceita aringleb.com, e só no upload.
  O `/admin/` tem CSP estrita. `/api/public/release` traz a #1, igual a
  `cms/content`.
- **Sem build hook não há publicação:** um editor de teste, logado no Worker
  de produção, tentou publicar e recebeu **503 `deploy_hook_missing`**. Nada
  foi gravado e as publicações continuaram só a #1. Os drafts ficam salvos.
- **Testes:** unitários 25/25. Locais: api 9, editor 10, publish 6 e
  history 2 (27/27). Remotos no dev: api 9, ops 8 e ui 10.

### Git

- A branch `cms/visual-cms` existe só neste computador e nunca foi enviada.
  A `main` está intacta (`6c735c8`, igual a `origin/main`).
- O e-mail da cliente foi removido **de todo o histórico** da branch. Nenhum
  commit o contém.
- O repositório é público. O que vai ficar visível com o push não é segredo:
  código, conteúdo do site já público, a URL workers.dev e o id da conta
  Cloudflare.

---

## 1. Aprovação pendente: banner de consentimento e Google Ads

**Isto bloqueia o merge (S13), e a resposta precisa chegar antes de marcar a
sessão.** Se a cliente não aprovar como está, é preciso mudar o código e
testar de novo antes, porque na sessão não há tempo para isso.

**Hoje, no site no ar:**
- O Google Ads (`AW-18511490026`) carrega em toda visita, sem perguntar.
- Não existe banner.

**Com o CMS:**
- Aparece um banner "Your privacy", com os botões **Accept** e **Decline**.
  O texto pode ser editado pela cliente em *Tracking & Integrations*.
- Antes da resposta, nenhum script do Google é baixado. O Consent Mode começa
  como "denied".
- **Accept:** carrega uma única tag gtag.js, para o Google Ads e o GA4 juntos
  (se o GA4 for configurado).
- **Decline:** nada carrega.
- Um navegador com Global Privacy Control conta como Decline.
- "Cookie settings", no rodapé, reabre o banner. Retirar o consentimento
  recarrega a página.
- O mesmo ID `AW-18511490026` continua configurado. Nada se perde.

**Consequência a explicar:** as conversões do Google Ads deixam de contar os
visitantes que recusam ou ignoram o banner. Os números do Ads podem cair sem
que o tráfego real tenha caído.

**Pergunta para a cliente, em uma linha:**
> "Podemos publicar com o banner de cookies? O Google Ads passa a carregar só
> para quem clicar em Accept, e as conversões medidas podem diminuir."

Registro: data, resposta e canal: ______________________

---

## 2. Antes da sessão (sem a Netlify)

### 2.1 Uma única mensagem para a cliente

1. A aprovação da parte 1.
2. **O papel dela na Netlify:** Team → Members. Precisa ser **Owner** ou
   **Developer**, porque a sessão vai editar variáveis, build hooks e o
   repositório.
3. **Um print do plano:** Team settings → Billing (às vezes "Usage & billing").
   Serve para saber se é um plano **Legacy** (Starter/Pro antigos) ou **por
   créditos**. No plano por créditos, cada publicação consome créditos de
   deploy de produção. Se a Netlify oferecer migrar de Legacy para créditos,
   **não aceitar**: a migração é irreversível.
4. **O nome do site na Netlify** (o `xxxx.netlify.app`). Com ele dá para
   prever a URL do preview, `deploy-preview-N--xxxx.netlify.app`.
5. O compromisso de **não fazer deploy manual** até a sessão. Se ela tiver
   feito algum depois de 23/11, que avise.
6. Marcar a sessão: cerca de 90 minutos, com ela logada na Netlify e você no
   GitHub e no terminal.

### 2.2 Você, depois da resposta e antes da sessão

1. Push da branch:
   `git push -u origin cms/visual-cms`.
   A Netlify ainda não está ligada ao repositório, então o push não gera build
   nem publicação.
2. Conferir no GitHub que a branch chegou e que não há PR aberto.

### 2.3 Na manhã da sessão (5 minutos)

```sh
npm run check:live                     # exit 0: o site no ar ainda é o snapshot do seed
npm test                               # 25/25
cd cms && npx wrangler whoami          # conta c00993…c2
curl -s https://aringleb-cms.aringleb-cms.workers.dev/api/auth/me   # 401 com "environment":"production"
npx wrangler secret list               # só UPLOAD_SECRET
```

Se o `check:live` falhar, **não comece a sessão** antes de fazer o item 2.4.

### 2.4 Se o site no ar mudou

Isto só vale enquanto ninguém tiver editado em produção, ou seja, antes do S11.

1. Salvar as páginas novas em `cms/migration/production/`, com o mesmo nome
   de arquivo, e atualizar a data no `README.txt` dessa pasta.
2. `npm run cms:migrate`, depois revisar o `git diff cms/content` e fazer o commit.
3. `npm run check:live` (exit 0), depois `npm run build` e
   `npm run check:parity` (6/6).
4. Recarregar o conteúdo de produção:
   ```sh
   cd cms
   npx wrangler d1 execute DB --remote --command "DELETE FROM media_refs; DELETE FROM revisions; DELETE FROM releases; DELETE FROM documents;"
   npm run seed:remote
   ```
5. Conferir que `/api/public/release` traz a #1 com o conteúdo novo.

---

## 3. A sessão na Netlify (em ordem)

Só avance para o passo seguinte quando a verificação do passo atual conferir.
Os pontos de parada estão marcados com **PARE**.

### Fase 1: proteger o site atual

| # | Ação | Onde | Verificação |
|---|---|---|---|
| S1 | Confirmar o plano (Legacy ou por créditos). **Não** aceitar migração. | Team settings → Billing | Fazer um print. |
| S2 | Anotar o deploy publicado agora: id, data e o selo "Published". Se houver a opção *Download deploy*, baixar o zip como cópia extra. | Deploys | Anotar o id: ________ |
| S3 | **Travar a publicação automática**: *Lock publishing* (ou *Stop auto publishing*). | Deploys | Aparece o aviso "Auto publishing is locked". **PARE** se não aparecer. |
| S4 | Só olhar, sem mexer: anotar o domínio e o HTTPS. | Domain management | aringleb.com como primário; www redireciona. |

### Fase 2: GitHub sem publicar nada

| # | Ação | Onde | Verificação |
|---|---|---|---|
| S5 | **Link repository** → GitHub. Instalar e autorizar o app da Netlify **só** no repositório `Storckmota/aringleb` (*Only select repositories*). Branch de produção: `main`. Deixar os campos de build vazios, porque o `netlify.toml` define `npm run build`, `dist` e Node 22. | Site configuration → Build & deploy → Continuous deployment | A Netlify pode começar um build da `main` antiga (`6c735c8`). Com o S3 ele **não é publicado**. Em Deploys, o deploy publicado continua sendo o do S2. **PARE** se não for. |
| S6 | Production branch `main`. Branch deploys: **None**. Deploy previews: **Any pull request**. | Branches and deploy contexts | Só a `main` publica; os PRs geram preview. |
| S7 | Variável `CMS_API_URL = https://aringleb-cms.aringleb-cms.workers.dev`, escopo Builds, em todos os contextos. Não é segredo. | Site configuration → Environment variables | Aparece na lista. |

### Fase 3: build hook

| # | Ação | Onde | Verificação |
|---|---|---|---|
| S8 | Build hook **"CMS publish"**, branch `main`. Copiar a URL e colar **direto no terminal**: `cd cms && npx wrangler secret put DEPLOY_HOOK_URL`. | Build & deploy → Build hooks | `npx wrangler secret list` mostra `DEPLOY_HOOK_URL` e `UPLOAD_SECRET`. A partir daqui uma publicação dispara um build, mas o S3 impede que ele vá ao ar, e ninguém tem acesso ao editor ainda. |

### Fase 4: deploy preview

| # | Ação | Onde | Verificação |
|---|---|---|---|
| S9 | Abrir o PR `cms/visual-cms` → `main` e esperar o deploy preview. | GitHub / Deploys | O log do build mostra "Editor built for netlify into dist" e termina sem erro. |
| S10 | Conferir o preview: `npm run check:live -- --dist --origin https://deploy-preview-N--xxxx.netlify.app`, depois de rodar localmente `CMS_API_URL=https://aringleb-cms.aringleb-cms.workers.dev npm run build`. Rodar também `curl -s <preview>/api/auth/me`. | terminal | As 6 páginas e o sitemap são byte a byte o build local, que já passou na paridade. `/api/auth/me` responde 401 `production` pelo proxy. `<preview>/admin/` mostra o login. |
| S11 | **Testar o editor pelo proxy, sem publicar.** 1) Liberar a origem do preview por um tempo: `cd cms && npx wrangler deploy --var ALLOWED_ORIGINS:"https://aringleb.com,https://deploy-preview-N--xxxx.netlify.app"`. 2) Criar o convite de teste: `npm run user -- invite --email session-test@example.test --name "Session Test" --url https://deploy-preview-N--xxxx.netlify.app --remote`. 3) Abrir o link, criar a passkey, editar o título da Home (autosave), enviar uma foto e abrir o History. 4) Desfazer: History → restaurar a versão anterior do draft e apagar a foto de teste na biblioteca. **Não publicar**: o hook construiria a `main` antiga, que ainda não tem o CMS, então isso não provaria nada. | navegador | Login, autosave e upload funcionam pelo proxy (cookie e `Origin` repassados; respostas bem abaixo dos 26 s da Netlify). |
| S12 | Voltar `ALLOWED_ORIGINS` só para aringleb.com: `npm run deploy`. | terminal | O deploy mostra `ALLOWED_ORIGINS ("https://aringleb.com")`. |

### Fase 5: ir ao ar

| # | Ação | Onde | Verificação |
|---|---|---|---|
| S13 | **Portão:** a aprovação da parte 1 registrada, e S10 e S11 OK. Fazer o **merge** do PR. A Netlify constrói a `main` nova; com o S3, o build fica pronto mas não é publicado. | GitHub / Deploys | O build da `main` termina sem erro. Abrir a URL única desse deploy: as páginas aparecem e o banner também. |
| S14 | Publicar **esse** deploy (*Publish deploy*) e depois **destravar** a publicação automática. | Deploys | Rodar `npm run check:live -- --dist` (o `dist/` do S10): as 6 páginas e o sitemap são idênticos. `curl -s https://aringleb.com/ \| grep cms-release` mostra `content="1"`. |
| S15 | **Ciclo completo em aringleb.com.** 1) Novo convite para o mesmo usuário de teste com `--url https://aringleb.com` (a passkey do preview não vale no domínio real). 2) Em aringleb.com/admin/: uma edição pequena e reversível, depois **Publish**, com a nota "Teste da sessão de integração". 3) O editor mostra "Publishing…" e depois "Done. Your changes are live on aringleb.com.", em cerca de 1 a 2 min de build. 4) Conferir a mudança no site. 5) History → restaurar a publicação #1 → Publish, com a nota "Revertido após o teste". | painel e site | Ficam a publicação #2 (teste) e a #3 (volta ao conteúdo da #1). Depois, `npm run check:live -- --dist` volta a dar tudo idêntico, já que o conteúdo da #3 é igual ao da #1 (só a tag `cms-release` muda para `3`; refazer o build local antes de comparar). |
| S16 | Desativar o usuário de teste: `npm run user -- disable --email session-test@example.test --remote`. Depois, `npm run user -- list --remote`. | terminal | Nenhum usuário ativo além dos que você decidir manter. |
| S17 | Encerrar: a publicação automática está destravada e o deploy publicado é o do S15. Anotar o id. | Deploys | Anotar o id: ________ |

Builds esperados na Netlify durante a sessão:
- o da `main` antiga no S5, que talvez aconteça;
- o do preview, mais algum de correção;
- o do merge;
- dois no S15.

Ao todo, de 4 a 6 builds. Num plano por créditos, os de produção são o do
merge e os dois do S15.

---

## 4. Depois da sessão

1. **Convite da Fernanda**, só depois do S17. O e-mail vai só na linha de
   comando:
   `cd cms && npm run user -- invite --email <client-email> --name "Fernanda" --remote`.
   Enviar o link por canal privado. Ele é de uso único e vale 72 h. No primeiro
   acesso ela cria a passkey (Face ID, digital, Windows Hello ou PIN). Para
   outro aparelho, ela usa o menu → *Add another device*.
2. **Primeira semana:**
   - Rodar `npx wrangler tail` (ou Workers → Logs) e procurar `exceededCpu`.
     Nos testes, o pior caso foi 11 ms no upload de uma foto de 21 MB, e
     nenhum pedido passou do limite. Se aparecer com frequência, a saída é o
     Workers Paid (US$ 5/mês), só com aprovação.
   - Num plano por créditos, acompanhar o consumo. O editor mostra quantas
     publicações foram feitas no mês.
3. O dev continua disponível para testes (`node scripts/dev-remote.mjs …`),
   isolado de produção.

---

## 5. Rollback (por fase)

| Situação | O que fazer | Efeito |
|---|---|---|
| Antes do S13 | Nada a desfazer: o site não mudou. Deixar a publicação travada (S3) até decidir. | — |
| O site tem problema depois do S14 | Deploys → o deploy anotado no **S2** → *Publish deploy*. Travar a publicação de novo. | Imediato, sem build. O site volta a ser o de antes do CMS. |
| Desligar só a publicação pelo CMS | `cd cms && npx wrangler secret delete DEPLOY_HOOK_URL` | Toda publicação passa a ser recusada (503). O site fica como está e os drafts são preservados. |
| Tirar o CMS do build | Remover `CMS_API_URL` na Netlify e fazer um novo deploy. | O build volta a usar `cms/content/*.json`. O site público não depende do Worker. |
| Conteúdo errado publicado | Editor → History → *Restore* → Publish. | Nova publicação com o conteúdo anterior. |
| Banco | `npx wrangler d1 time-travel restore aringleb-cms --timestamp=<ISO>` (7 dias no plano gratuito) ou `npx wrangler d1 export aringleb-cms --remote --output=backup.sql`. | Restaura o D1 de produção. |
| Versão do Worker | `npx wrangler rollback` (escolher a versão anterior). | Só o Worker de produção. |

---

## 6. Riscos e como estão cobertos

| Risco | Cobertura |
|---|---|
| Publicar a `main` antiga (mais velha que o site no ar) ao ligar o repositório | S2 + S3 antes do S5; parada obrigatória se o deploy publicado mudar. |
| Importar uma versão antiga do conteúdo | `check:live` no dia (2.3); procedimento 2.4 se o site mudou. |
| Uma publicação que parece ter dado certo sem ter ido ao ar | Sem hook, o Worker de produção recusa com 503 (comprovado). Com hook, o editor só diz "live" quando aringleb.com mostra o `cms-release` novo. |
| Segredo vazado | O build hook vai direto do navegador para o `wrangler secret put`. O repositório público não tem segredo nem e-mail (verificado em todo o histórico). |
| Origem do preview esquecida em `ALLOWED_ORIGINS` | S12 (`npm run deploy` volta ao `wrangler.toml`). |
| Usuário de teste ativo em produção | S16. O `prod-smoke@example.test` de 24/11 já está desativado. |
| Créditos da Netlify | S1, e só 3 builds de produção previstos na sessão. |
| Limite de CPU do Workers Free (10 ms) | Medido: no pior caso 11 ms, nenhum `exceededCpu`; monitorar na primeira semana. |
| Timeout do proxy da Netlify (26 s) | Os uploads vão direto ao Worker (`uploadBase`), não pelo proxy. Login e publicação levaram no máximo 1,4 s no dev (medido pelo `wrangler tail`). |
| Build no Windows com CRLF dá hashes de CSP diferentes | Só afeta checkouts CRLF locais; a Netlify usa Linux (LF), e o ensaio foi feito com LF. |
| Banner não aprovado | Parte 1, resolvida antes de marcar a sessão. |
