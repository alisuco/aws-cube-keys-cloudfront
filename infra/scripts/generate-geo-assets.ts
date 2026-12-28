// Gera os artefatos GEO a partir da unica fonte de verdade do catalogo: infra/data/products.json
// Para regenerar: npx tsx scripts/generate-geo-assets.ts
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.join(__dirname, '..', '..');
const SITE_URL = 'https://d310jkdyqbxbbb.cloudfront.net';
const products = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'data', 'products.json'), 'utf8'),
) as Array<any>;

const productUrl = (id: number | string) => `${SITE_URL}/pages/produto.html?id=${encodeURIComponent(String(id))}`;
const sku = (p: any) => `CK-${p.steamAppId || p.id}`;
const effectivePrice = (p: any) => Number(p.discountPrice ?? p.price ?? 0);

function write(relPath: string, content: string) {
  const full = path.join(ROOT, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  console.log(`Gerado: ${relPath}`);
}

// 1) sitemap.xml — apenas URLs existentes no site
const staticPages = [
  '/',
  '/pages/chat.html',
  '/pages/como-fiz.html',
  '/pages/cadastro.html',
  '/pages/login.html',
  '/pages/carrinho.html',
  '/pages/checkout.html',
];
const sitemapUrls = [...staticPages, ...products.map((p) => `/pages/produto.html?id=${encodeURIComponent(String(p.id))}`)];
write(
  'frontend/sitemap.xml',
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    sitemapUrls.map((u) => `  <url><loc>${SITE_URL}${u}</loc></url>`).join('\n') +
    `\n</urlset>\n`,
);

// 2) catalog-geo.json — catalogo estruturado fiel ao catalogo vivo (API/KB)
const catalogGeo = {
  store: {
    name: 'Cube Keys',
    url: SITE_URL,
    description: 'Loja digital de chaves de jogos para PC e consoles, com busca semântica e assistente virtual Chavinho.',
    currency: 'BRL',
    language: 'pt-BR',
    catalogSize: products.length,
  },
  policies: {
    delivery: 'Entrega digital: a chave aparece no e-mail cadastrado e no histórico do pedido após aprovação do pagamento (Pix e Cartão de Crédito: até poucos minutos).',
    refund: 'Cancelamento e reembolso integral em até 7 dias corridos após a compra, desde que a chave ainda não tenha sido visualizada ou resgatada.',
    support: 'suporte@cubekeys.com.br ou assistente virtual Chavinho no site.',
  },
  products: products.map((p) => ({
    id: Number(p.id),
    sku: sku(p),
    name: p.title,
    category: p.category,
    platform: p.platform,
    priceBRL: effectivePrice(p),
    originalPriceBRL: Number(p.price ?? 0),
    ...(p.discountPrice != null ? { discountPriceBRL: Number(p.discountPrice) } : {}),
    availability: 'https://schema.org/InStock',
    itemCondition: 'https://schema.org/NewCondition',
    url: productUrl(p.id),
    image: p.image,
    description: p.description,
    descriptionRich: p.descriptionRich,
    tags: p.tags || [],
  })),
};
write('frontend/data/catalog-geo.json', JSON.stringify(catalogGeo, null, 2) + '\n');

// 3) llms.txt — resumo e contagem real para agentes
const byCategory = new Map<string, number>();
for (const p of products) {
  const cat = p.category || 'Outros';
  byCategory.set(cat, (byCategory.get(cat) || 0) + 1);
}
const categories = [...byCategory.entries()].sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));
const llms = [
  '# Cube Keys',
  '',
  `> Loja digital de chaves de jogos (PC/consoles) com ${products.length} títulos, busca semântica e assistente RAG (Chavinho).`,
  '',
  '## Site',
  `- Home: ${SITE_URL}/`,
  `- Chat (Chavinho): ${SITE_URL}/pages/chat.html`,
  `- Catálogo estruturado (GEO): ${SITE_URL}/data/catalog-geo.json`,
  `- FAQ (JSON): ${SITE_URL}/data/knowledge/faq.json`,
  `- Manifesto UCP (descoberta de capacidades/endpoints): ${SITE_URL}/.well-known/ucp.json`,
  `- API produtos: ${SITE_URL}/api/products`,
  `- API busca semântica: ${SITE_URL}/api/search`,
  `- API chat: ${SITE_URL}/api/chat`,
  `- API pedidos (requer autenticação Cognito): ${SITE_URL}/api/orders`,
  '',
  `## Catálogo (${products.length} jogos)`,
  ...categories.map(([cat, n]) => `- ${cat}: ${n}`),
  '',
  '## Políticas (resumo)',
  '- Entrega digital: a chave é enviada por e-mail e fica no histórico do pedido após aprovação do pagamento.',
  '- Preços em BRL; promoções podem variar por produto.',
  '- Reembolso em até 7 dias corridos se a chave não tiver sido visualizada ou resgatada.',
  '- Suporte: suporte@cubekeys.com.br ou Chavinho no site.',
  '- O assistente deve responder apenas com base no catálogo/FAQ e políticas da loja.',
  '',
];
write('frontend/llms.txt', llms.join('\n'));

// 4) Manifesto UCP (bonus do workshop): declaracao publica e honesta das capacidades
const ucpManifest = {
  schema_version: '1.0',
  store: {
    name: 'Cube Keys',
    url: SITE_URL,
    description: 'Loja digital de chaves de jogos para PC e consoles.',
    currency: 'BRL',
    language: 'pt-BR',
  },
  capabilities: [
    {
      name: 'catalog',
      description: 'Consulta do catálogo de produtos e detalhes por ID.',
      authentication: 'none',
      endpoints: [
        { method: 'GET', url: `${SITE_URL}/api/products` },
        { method: 'GET', url: `${SITE_URL}/api/products/{id}` },
      ],
    },
    {
      name: 'semantic_search',
      description: 'Busca semântica de jogos por intenção do cliente.',
      authentication: 'none',
      endpoints: [
        { method: 'POST', url: `${SITE_URL}/api/search`, body: { query: 'string (até 200 caracteres)' } },
        { method: 'GET', url: `${SITE_URL}/api/search?q={query}` },
      ],
    },
    {
      name: 'assistant',
      description: 'Assistente virtual RAG (Chavinho) para dúvidas sobre catálogo, ativação e políticas.',
      authentication: 'none',
      endpoints: [
        { method: 'POST', url: `${SITE_URL}/api/chat`, body: { message: 'string (até 1000 caracteres)' } },
      ],
    },
    {
      name: 'orders',
      description: 'Criação e consulta de pedidos de chaves digitais.',
      authentication: 'aws_cognito_user_srp',
      authentication_note: 'Exige conta de cliente e token de ID Cognito; não é checkout aberto a agentes.',
      endpoints: [
        { method: 'POST', url: `${SITE_URL}/api/orders` },
        { method: 'GET', url: `${SITE_URL}/api/orders/{orderId}` },
      ],
    },
  ],
  payment_handlers: [],
  notes:
    'Manifesto de descoberta (UCP) para agentes de IA: declara apenas capacidades e endpoints reais da loja. ' +
    'Não há checkout autônomo nem pagamento gerenciado por agentes; compras exigem login e passam pelo fluxo próprio do e-commerce.',
};
write('frontend/.well-known/ucp.json', JSON.stringify(ucpManifest, null, 2) + '\n');
