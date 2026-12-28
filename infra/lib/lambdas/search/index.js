// Busca semântica: POST /api/search (e GET /api/search?q=)
// Recupera produtos relevantes via Amazon Bedrock Knowledge Base (S3 Vectors)
// — sem varredura local do DynamoDB, sem cálculo de cosseno em memória.
const { BedrockAgentRuntimeClient, RetrieveCommand } = require('@aws-sdk/client-bedrock-agent-runtime');

const rt = new BedrockAgentRuntimeClient({ region: process.env.BEDROCK_REGION || 'us-east-1' });

const KNOWLEDGE_BASE_ID = process.env.KNOWLEDGE_BASE_ID;

function reply(statusCode, body) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  };
}

async function retrieveProducts(query, topK = 10) {
  if (!KNOWLEDGE_BASE_ID) return [];
  const command = new RetrieveCommand({
    knowledgeBaseId: KNOWLEDGE_BASE_ID,
    retrievalQuery: { text: query, type: 'TEXT' },
    retrievalConfiguration: {
      vectorSearchConfiguration: {
        numberOfResults: topK,
        overrideSearchType: 'SEMANTIC',
        filter: {
          equals: { key: 'docType', value: 'product' },
        },
      },
    },
  });
  const res = await rt.send(command);
  return res.retrievalResults || [];
}

function relevanceBoost(query, p) {
  const q = String(query || '').toLowerCase();
  const hay = `${p.title || ''} ${p.category || ''} ${(p.tags || []).join(' ')}`.toLowerCase();
  let boost = 0;
  for (const token of q.split(/\s+/).filter((t) => t.length > 2)) {
    if (hay.includes(token)) boost += 0.03;
  }
  const has = (...terms) => terms.some((t) => q.includes(t));
  const hayHas = (...terms) => terms.some((t) => hay.includes(t));
  if (has('tiro', 'fps', 'shooter') && hayHas('fps', 'tiro', 'shooter')) boost += 0.12;
  if (has('corrida', 'racing', 'carro') && hayHas('corrida', 'racing')) boost += 0.12;
  if (has('rpg') && hayHas('rpg')) boost += 0.08;
  if (has('terror', 'horror') && hayHas('terror', 'horror', 'survival horror')) boost += 0.1;
  if (has('luta', 'fight') && hayHas('luta', 'fighting')) boost += 0.1;
  return boost;
}

function mapResultToProduct(item) {
  const m = item.metadata || {};
  const tagsRaw = m.tags;
  let tags = [];
  if (tagsRaw) {
    try {
      tags = typeof tagsRaw === 'string' ? JSON.parse(tagsRaw) : Array.isArray(tagsRaw) ? tagsRaw : [String(tagsRaw)];
    } catch {
      tags = [String(tagsRaw)];
    }
  }
  return {
    id: m.productId != null ? Number(m.productId) : undefined,
    title: m.title || '',
    category: m.category || '',
    platform: m.platform || '',
    price: m.price != null ? Number(m.price) : undefined,
    discountPrice: m.discountPrice != null ? Number(m.discountPrice) : undefined,
    descriptionRich: m.descriptionRich || '',
    image: m.image || '',
    url: m.url || '',
    tags,
    score: item.score != null ? Number(item.score) : 0,
    source: 'kb',
  };
}

exports.handler = async (event) => {
  try {
    let query = '';
    const qs = event.queryStringParameters || {};
    if (qs.q || qs.query) {
      query = String(qs.q || qs.query).trim();
    } else if (event.body) {
      const body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body);
      query = String(body.query || body.q || '').trim();
    }
    if (!query) {
      return reply(400, { error: 'Query de busca nao informada' });
    }
    if (query.length > 200) {
      return reply(400, { error: 'Query de busca muito longa (maximo 200 caracteres)' });
    }

    const results = await retrieveProducts(query, 10);

    if (results.length === 0) {
      return reply(200, { query, results: [] });
    }

    const clean = results
      .map(mapResultToProduct)
      .map((p) => ({ ...p, score: Number(((p.score || 0) + relevanceBoost(query, p)).toFixed(4)) }))
      .sort((a, b) => (b.score || 0) - (a.score || 0))
      .slice(0, 10);
    return reply(200, { query, results: clean });
  } catch (error) {
    console.error('Erro na busca semantica:', error);
    return reply(500, { error: 'Erro interno na busca' });
  }
};
