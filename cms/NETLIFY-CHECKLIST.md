# Integração com a Netlify — lista única de ações

Tudo que depende de acesso à conta Netlify da cliente está aqui, em ordem.
O repositório já contém os arquivos necessários; nenhuma destas ações foi
executada.

## Antes de pedir acesso (já pronto no repositório)

| Item | Onde | Situação |
|---|---|---|
| Build do site + painel em `/admin/` | `package.json` → `npm run build` (Vite + `cms/scripts/build-editor.mjs --target netlify`) | pronto, testado localmente |
| Proxy `/api/*` e `/media/*` → Worker | gerado no build em `dist/_redirects` a partir de `CMS_API_URL` | pronto, testado com o simulador local |
| Headers de segurança do painel (CSP etc.) | gerado no build em `dist/_headers` | pronto |
| Configuração de build | `netlify.toml` (comando, pasta `dist`, Node 22) | pronto |
| Conteúdo aprovado | `cms/content/*.json` = produção de 2026-11-23, verificado sem mudanças no site em 23/11 (paridade 6/6, bundles JS com o mesmo hash da produção) | pronto |

O site publicado continua sendo a fonte da verdade: o primeiro deploy pela
Netlify gera exatamente o mesmo HTML e os mesmos bundles que estão no ar
(`npm run check:parity`). Nada antigo do GitHub substitui o que está publicado.

## Pré-requisito do lado Cloudflare (produção)

Criar só quando for integrar (hoje existem apenas os recursos de desenvolvimento):

1. `npx wrangler d1 create aringleb-cms` e colocar o id em `wrangler.toml` (nível superior).
2. `npx wrangler r2 bucket create aringleb-cms-media`.
3. `npx wrangler d1 migrations apply DB --remote` e `npm run seed:remote`.
4. `npx wrangler secret put UPLOAD_SECRET` (valor aleatório de 32+ caracteres; nunca no Git).
5. `npm run deploy` → anotar a URL `https://aringleb-cms.<conta>.workers.dev`.

## Com acesso à Netlify

1. **Confirmar o plano** (Team → Billing → Plan details): Legacy ou Credit-based.
   Se for Legacy, não aceitar migração para créditos (é permanente).
2. **Conectar ao GitHub**: Site configuration → Build & deploy → Link repository →
   `Storckmota/aringleb`, branch de produção `main`. As demais opções vêm do
   `netlify.toml`. Conectar não altera o site publicado.
3. **Variável de ambiente** (Site configuration → Environment variables):
   `CMS_API_URL = https://aringleb-cms.<conta>.workers.dev` (não é segredo).
4. **Build hook**: Build & deploy → Build hooks → “CMS publish”, branch `main`.
   Guardar a URL no Worker de produção:
   `npx wrangler secret put DEPLOY_HOOK_URL` (é segredo; não colar em chat nem no Git).
5. **Deploy preview**: abrir um pull request de `cms/visual-cms` para `main`.
   A Netlify gera `deploy-preview-N--<site>.netlify.app` sem consumir créditos.
   Conferir:
   - as 5 páginas idênticas ao site no ar;
   - `/admin/` abre a tela de login;
   - `/api/auth/me` responde 401 (proxy funcionando).
   O login por passkey só funciona no domínio final (aringleb.com). Para
   testar o painel no preview: adicionar a origem exata do preview em
   `ALLOWED_ORIGINS` do Worker e criar um convite com `--url` igual a ela.
6. **Itens que só a Netlify real confirma** (não documentados por ela):
   - o proxy repassa o cookie de sessão e o cabeçalho `Origin`;
   - respostas do proxy dentro do limite de 26 s (uploads vão direto ao Worker, não pelo proxy).
7. **Produção**: com aprovação, fazer o merge em `main`. A Netlify publica.
8. **Convite da cliente** (só depois do passo 7):
   `npm run user -- invite --email <client-email> --name "Fernanda" --remote`
   e enviar o link de uso único (72 h) por um canal privado.

## Rollback

- **Site**: Netlify → Deploys → deploy anterior → *Publish deploy* (imediato, sem créditos).
  O deploy manual atual continua disponível no histórico.
- **Conteúdo**: no CMS, History → *Restore* → Publish.
- **Banco**: D1 Time Travel (7 dias no plano gratuito) ou `wrangler d1 export`.
- **Desligar o CMS sem afetar o site**: remover `CMS_API_URL` da Netlify; o
  build volta a usar `cms/content/*.json` e o site público não depende do Worker.
