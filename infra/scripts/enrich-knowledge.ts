// Script de enriquecimento da base de conhecimento (FAQ) com embeddings (Titan)
import * as fs from 'fs';
import * as path from 'path';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';

const region = process.env.AWS_REGION || 'us-east-1';
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));
const bedrock = new BedrockRuntimeClient({ region });

const EMBEDDING_MODEL_ID = 'amazon.titan-embed-text-v2:0';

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
  const tableName = process.env.KNOWLEDGE_TABLE;
  if (!tableName) {
    console.error('Defina KNOWLEDGE_TABLE com o nome da tabela DynamoDB (ex: InfraStack-KnowledgeTable...).');
    process.exit(1);
  }

  const faqPath = path.join(__dirname, '..', '..', 'frontend', 'data', 'knowledge', 'faq.json');
  const docs = JSON.parse(fs.readFileSync(faqPath, 'utf8')) as Array<any>;

  console.log(`Iniciando enriquecimento da base de conhecimento (${docs.length} documentos)...`);

  for (const doc of docs) {
    const textToEmbed = `${doc.title}\n${doc.content}\n${(doc.tags || []).join(' ')}`;
    console.log(`\n[${doc.id}] ${doc.title}`);
    const embedding = await getEmbedding(textToEmbed);
    const item = {
      ...doc,
      embedding,
      updatedAt: new Date().toISOString(),
    };
    await ddb.send(new PutCommand({ TableName: tableName, Item: item }));
    console.log(`  - embedding gerado (${embedding.length}) e salvo no DynamoDB`);
  }

  console.log('\nBase de conhecimento enriquecida com sucesso.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
