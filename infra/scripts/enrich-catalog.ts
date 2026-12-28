// Script de enriquecimento de catálogo usando Amazon Bedrock (Nova Lite + Titan Embeddings V2)
import * as fs from 'fs';
import * as path from 'path';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';

const region = process.env.AWS_REGION || 'us-east-1';
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));
const bedrock = new BedrockRuntimeClient({ region });

const CHAT_MODEL_ID = process.env.BEDROCK_CHAT_MODEL_ID || 'amazon.nova-lite-v1:0';
const EMBEDDING_MODEL_ID = 'amazon.titan-embed-text-v2:0';

async function generateEnrichedContent(product: any): Promise<{ descriptionRich: string; tags: string[] }> {
  const prompt = `Você é um redator de e-commerce de jogos. Use SOMENTE os dados reais fornecidos abaixo. NÃO invente gênero, história, modos, notas, prêmios, desenvolvedora ou recursos que não estejam no texto.

Dados reais do jogo:
- Título: ${product.title}
- Categoria (real): ${product.category}
- Plataforma: ${product.platform}
- Descrição oficial (fonte Steam): ${product.description}

Tarefa:
1. Escreva "descriptionRich" em português do Brasil (2 a 3 frases), fiel à descrição oficial, com tom profissional de loja.
2. Gere "tags" com 4 a 6 tags curtas e reais, coerentes com a categoria/plataforma/descrição (sem inventar).

Responda SOMENTE com JSON válido, sem markdown:
{"descriptionRich":"...","tags":["..."]}`;

  const payload = {
    messages: [{ role: 'user', content: [{ text: prompt }] }],
    inferenceConfig: { maxTokens: 512, temperature: 0.2, topP: 0.9 },
  };

  const command = new InvokeModelCommand({
    modelId: CHAT_MODEL_ID,
    contentType: 'application/json',
    accept: 'application/json',
    body: JSON.stringify(payload),
  });

  const resp = await bedrock.send(command);
  const result = JSON.parse(Buffer.from(resp.body).toString('utf-8'));
  let text = result?.output?.message?.content?.[0]?.text || result?.content?.[0]?.text || '';

  text = text.replace(/```json/g, '').replace(/```/g, '').trim();
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (jsonMatch) text = jsonMatch[0];
  try {
    const parsed = JSON.parse(text);
    return {
      descriptionRich: typeof parsed.descriptionRich === 'string' && parsed.descriptionRich.trim()
        ? parsed.descriptionRich.trim()
        : product.description,
      tags: Array.isArray(parsed.tags) && parsed.tags.length
        ? parsed.tags.map((t: any) => String(t)).slice(0, 6)
        : [product.category, product.platform],
    };
  } catch (e) {
    console.warn('Falha ao parsear JSON do modelo, usando fallback. Texto:', text);
    return {
      descriptionRich: product.description,
      tags: [product.category, product.platform],
    };
  }
}

async function getEmbedding(text: string): Promise<number[]> {
  const payload = { inputText: text, dimensions: 512, normalize: true };
  const command = new InvokeModelCommand({
    modelId: EMBEDDING_MODEL_ID,
    contentType: 'application/json',
    accept: 'application/json',
    body: JSON.stringify(payload),
  });
  const resp = await bedrock.send(command);
  const result = JSON.parse(Buffer.from(resp.body).toString('utf-8'));
  return result.embedding;
}

async function main() {
  const tableName = process.env.PRODUCTS_TABLE;
  if (!tableName) {
    console.error('Defina PRODUCTS_TABLE com o nome da tabela DynamoDB.');
    process.exit(1);
  }

  const productsPath = path.join(__dirname, '..', 'data', 'products.json');
  const products = JSON.parse(fs.readFileSync(productsPath, 'utf8'));

  console.log(`Iniciando enriquecimento de ${products.length} produtos com ${CHAT_MODEL_ID}...`);

  for (const product of products) {
    console.log(`Enriquecendo: ${product.title}...`);
    try {
      const { descriptionRich, tags } = await generateEnrichedContent(product);

      const textToEmbed = `${product.title}. ${product.category}. ${product.platform}. ${descriptionRich} ${tags.join(' ')}`;
      const embedding = await getEmbedding(textToEmbed);

      const enrichedProduct = {
        ...product,
        descriptionRich,
        tags,
        embedding,
      };

      await ddb.send(new PutCommand({
        TableName: tableName,
        Item: enrichedProduct,
      }));

      console.log(`  [OK] ${product.title}`);
    } catch (err) {
      console.error(`  [ERRO] ${product.title}:`, err);
    }
  }

  console.log('Enriquecimento concluído!');
}

main().catch(console.error);
