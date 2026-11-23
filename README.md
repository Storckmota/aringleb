# Alexander Ringleb — site oficial

Site editorial multipágina de Alexander Ringleb, construído com HTML, CSS,
JavaScript e Vite. O projeto mantém a identidade visual aprovada, apresenta o
histórico profissional, os Cases, Press/Blog, Insights, Opportunities e Contact.

## Desenvolvimento local

Requisitos: Node.js 20+ e npm.

```bash
npm ci
npm run dev
```

Validação completa antes de publicar:

```bash
npm test
npm run build
npm run check:site
```

Para revisar o build localmente:

```bash
npm run preview
```

## Rotas

| Rota | Conteúdo |
|---|---|
| `/` | Hero, trajetória, About, Cases e destaques de Insights |
| `/press/` | Cobertura externa e artigos editoriais publicados |
| `/insights/` | Conteúdo de social media |
| `/opportunities/` | Diagnóstico, E-2, EB-5 e aviso importante |
| `/contact/` | Formulário e canais de contato |
| `/cases/` | Compatibilidade: encaminha para `/#cases` |

## Estrutura

```text
index.html                 Home
press/index.html           Press e Blog
insights/index.html        Social Media
opportunities/index.html   Investment Opportunities
contact/index.html         Contato
cases/index.html           Encaminhamento legado
css/                       Estilos compartilhados e de artigos
js/                        Interações, motion, Cases e Social
assets/fonts/              Fontes locais Gamay
assets/img/                Imagens otimizadas usadas pelo site
cms/                       CMS visual: schema, renderer, editor, Worker
scripts/site-check.mjs      Verificação do build estático
vite.config.js              Entradas multipágina e geração editorial
```

Materiais brutos, documentos da cliente, capturas de auditoria e arquivos de
trabalho não pertencem ao repositório de produção. O diretório `assets/`
contém somente arquivos carregados pelo site.

## Conteúdo: Aringleb CMS

Todo o texto, as imagens, os links, o menu, o rodapé, o SEO e o rastreamento
das cinco páginas vêm do CMS visual em `cms/` (documentação em
[cms/README.md](cms/README.md)). Os arquivos HTML são os templates: mantêm a
marcação aprovada e marcam os pontos editáveis com atributos `data-cms-*`.
Durante o build, `cms/build/vite-plugin.mjs` renderiza o conteúdo publicado
dentro do HTML (SEO e visitantes sem JavaScript recebem a página completa) e
remove todo o vocabulário do editor.

- `CMS_API_URL` definido → usa a publicação atual do CMS; se o CMS falhar ou
  o conteúdo for inválido, o build falha e a Netlify mantém o deploy anterior.
- Sem `CMS_API_URL` → usa `cms/content/*.json` (conteúdo migrado da produção).

O conteúdo migrado foi extraído da versão publicada em 2026-11-23
(`cms/migration/production/`), que estava à frente deste repositório.
`npm run check:parity` compara o build com esse snapshot.

## Deploy na Netlify

O site é servido pela Netlify (`netlify.toml`):

- Build command: `npm run build`; publish directory: `dist`; Node 22;
- variável `CMS_API_URL` com o endereço do Worker do CMS;
- um Build Hook cuja URL fica como segredo `DEPLOY_HOOK_URL` no Worker; o CMS
  o chama uma vez a cada publicação.

## Regras de manutenção

- Não adicionar PDFs, fotografias originais pesadas ou screenshots de QA em
  `assets/`.
- Gerar versões WebP/JPEG adequadas e referenciá-las explicitamente no HTML.
- Não adicionar conteúdo fictício para Cases, links sociais ou matérias.
- Preservar `prefers-reduced-motion`, navegação por teclado e fallbacks sem JS.
- Rodar testes, build e `check:site` antes de qualquer deploy.

Pendências que dependem da cliente estão documentadas em `PENDING.md`.
