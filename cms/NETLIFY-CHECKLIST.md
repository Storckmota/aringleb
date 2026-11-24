# Integração com a Netlify — checklist de sessão única

Objetivo: fazer tudo o que depende da Netlify da cliente **em uma única
sessão**, sem pedir acesso de novo. Tudo o que pode ser preparado antes está
nas partes A e B. Nada desta lista foi executado.

Situação em 2026-11-24:

- O CMS está validado na Cloudflare, no Worker de desenvolvimento
  (`node scripts/dev-remote.mjs test | ui | ops`):
  - API remota;
  - editor no navegador;
  - restauração com imagens;
  - CPU medida.
- O site aringleb.com está intacto. Ele é servido pela Netlify (`Server: Netlify`),
  com `www` redirecionando (301) para o domínio sem www.
- O site no ar **não** corresponde à `main` do GitHub (6c735c8). Ele tem
  conteúdo mais novo, publicado manualmente. A branch `cms/visual-cms`
  reproduz o site no ar e existe só neste computador.

---

## A. Decisões para obter antes da sessão (cliente / você)

| # | Decisão | Por quê |
|---|---|---|
| A1 | **Banner de consentimento.** O site gerado pelo CMS só carrega o Google Ads (`AW-18511490026`) depois de "Accept" e mostra um banner. O site atual carrega o Ads sem pedir. | É uma mudança visível e afeta as conversões medidas. Precisa do "ok" da cliente. |
| A2 | **Quem entra na sessão.** O papel na Netlify precisa permitir editar variáveis, build hooks e o repositório vinculado (Owner ou Developer). | Sem isso, a sessão para no meio. |
| A3 | **GitHub.** Para vincular `Storckmota/aringleb` à Netlify, quem tem admin no repositório precisa autorizar o app da Netlify (normalmente você, logado durante a sessão). | A Netlify da cliente não enxerga o repositório sem essa autorização. |
| A4 | **Push da branch** `cms/visual-cms` para o GitHub. | O deploy preview precisa da branch no GitHub. Hoje ela é só local. |

## B. Preparar antes da sessão (sem a Netlify)

Cada item precisa do seu aval no momento. Nenhum mexe no site.

1. **Paridade com o site no ar, refeita no dia.** A cliente pode ter publicado
   algo manualmente depois de 23/11. Rodar `npm run check:parity` na raiz do site.
   Se houver diferença, trazer o conteúdo novo para `cms/content/*.json` antes
   de tudo.
2. **Produção na Cloudflare** (só recursos novos; dev fica como está):
   1. `npx wrangler d1 create aringleb-cms` e colocar o id no topo do `wrangler.toml`
      (hoje é um id fictício de propósito).
   2. `npx wrangler r2 bucket create aringleb-cms-media`.
   3. `npx wrangler d1 migrations apply DB --remote` e depois `npm run seed:remote`.
   4. `npx wrangler secret put UPLOAD_SECRET` (32+ caracteres aleatórios; nunca no Git).
   5. `npm run deploy` e anotar `https://aringleb-cms.aringleb-cms.workers.dev`.
   6. Conferir que `CMS_ENV` **não** está definido em produção. Sem ele, publicar
      sem build hook aparece como **falha** e nunca como sucesso.
3. **Ensaio do build da Netlify em casa:** na raiz do site, rodar
   `CMS_API_URL=<url de produção> npm run build`. Conferir `dist/_redirects` e
   `dist/_headers`, e rodar de novo `npm run check:parity` contra esse build.
4. **Push** da branch `cms/visual-cms` (decisão A4).

## C. Na sessão com a Netlify (em ordem)

| # | Ação | Onde | Verificação |
|---|---|---|---|
| C1 | Anotar o plano: Legacy ou por créditos. Se for Legacy, **não aceitar** a migração para créditos (é irreversível). | Team → Billing | Print da tela. |
| C2 | Anotar o deploy publicado agora (id e data). É o ponto de retorno. | Deploys | O id fica anotado. |
| C3 | **Travar a publicação automática** antes de vincular o repositório (*Lock publishing* / *Stop auto publishing*). | Deploys | Aparece o aviso "Auto publishing is locked". |
| C4 | Vincular o repositório `Storckmota/aringleb`, branch de produção `main`. O resto vem do `netlify.toml`. | Site configuration → Build & deploy → Link repository | O build da `main` antiga, se disparar, **não é publicado** (graças ao C3). |
| C5 | Variável `CMS_API_URL = https://aringleb-cms.aringleb-cms.workers.dev`. Não é segredo. | Site configuration → Environment variables | — |
| C6 | Build hook "CMS publish" na branch `main`. Copiar a URL **direto para o terminal**: `npx wrangler secret put DEPLOY_HOOK_URL`. Não colar em chat nem no Git. | Build & deploy → Build hooks | `wrangler secret list` mostra `DEPLOY_HOOK_URL`. |
| C7 | Abrir o PR `cms/visual-cms` → `main` e esperar o deploy preview. | GitHub / Deploys | Preview `deploy-preview-N--…netlify.app` pronto. |
| C8 | No preview: as 5 páginas iguais ao site no ar; `/admin/` mostra o login; `/api/auth/me` responde 401 (proxy funcionando); `/media/…` responde. | navegador + `curl` | Tudo confere. |
| C9 | Testar o painel no preview: adicionar temporariamente a origem do preview em `ALLOWED_ORIGINS`, criar um convite **de teste** com `--url` = preview, fazer login, editar, enviar foto e **publicar**. A publicação dispara o hook e gera um build. | Worker de produção | Login, upload e publicação funcionam pelo proxy (cookie e `Origin` repassados; resposta abaixo de 26 s). |
| C10 | Remover a origem do preview de `ALLOWED_ORIGINS` e desativar o usuário de teste (`npm run user -- disable --email …`). | Worker | Só resta `https://aringleb.com`. |
| C11 | Com a aprovação final, fazer o **merge** em `main`, **destravar** a publicação e conferir que o deploy publicado é o do merge. | GitHub / Deploys | aringleb.com no ar com `<meta name="cms-release">`, paridade OK, banner conforme A1. |
| C12 | Em aringleb.com/admin/: login de teste, uma edição pequena e publicar. O editor deve chegar a "Done. Your changes are live". Depois desfazer pelo History. | painel | Ciclo completo em produção. |

## D. Depois da sessão (sem a Netlify)

1. **Convite da cliente**, só depois do C12:
   `npm run user -- invite --email <e-mail da cliente> --name "Fernanda" --remote`.
   Enviar o link de uso único (72 h) por canal privado.
2. Acompanhar a CPU na primeira semana. Abrir `wrangler tail` (ou Workers → Logs)
   e procurar `exceededCpu`. Se aparecer com frequência, a saída é o Workers Paid
   (US$ 5/mês), que só deve ser contratado com aprovação.
3. Acompanhar os créditos da Netlify, se o plano for por créditos (cada publicação
   é um deploy de produção). O editor mostra quantas publicações foram feitas no mês.

## Rollback

- **Site:** Netlify → Deploys → o deploy anotado no C2 → *Publish deploy*.
  É imediato e não gera build.
- **Desligar o CMS sem afetar o site:** remover `CMS_API_URL`. O build volta a
  usar `cms/content/*.json`, e o site público não depende do Worker.
- **Conteúdo:** no editor, History → *Restore* → Publish.
- **Banco:** D1 Time Travel (7 dias no plano gratuito) ou `wrangler d1 export`.
