// Custom Resource: semea Products lendo o catálogo do S3 (fonte de verdade).
// Variáveis de ambiente (lidas em runtime):
// - PRODUCTS_TABLE: nome da tabela DynamoDB
// - CATALOG_BUCKET: bucket S3 onde o catálogo está armazenado
// - CATALOG_KEY: chave do objeto (ex: products.json)
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, BatchWriteCommand } = require('@aws-sdk/lib-dynamodb');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});

function getEnv() {
  const table = process.env.PRODUCTS_TABLE;
  const bucket = process.env.CATALOG_BUCKET;
  const key = process.env.CATALOG_KEY || 'products.json';
  return { table, bucket, key };
}

async function fetchCatalogFromS3() {
  const { bucket, key } = getEnv();
  if (!bucket) {
    throw new Error('CATALOG_BUCKET não configurado');
  }
  console.log(`Lendo catálogo de s3://${bucket}/${key}`);
  const resp = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const body = await resp.Body.transformToString();
  return JSON.parse(body);
}

exports.handler = async (event) => {
  if (event.RequestType === 'Delete') {
    return { PhysicalResourceId: 'cube-keys-products-seed' };
  }

  try {
    // Lê o catálogo do S3 (fonte de verdade)
    const products = await fetchCatalogFromS3();

    console.log(`Seed: ${products.length} produtos do S3, tipo do primeiro id = ${typeof products[0]?.id}`);

    const { table } = getEnv();
    if (!table) {
      throw new Error('PRODUCTS_TABLE não configurado');
    }

    const items = products.map((product) => ({
      ...product,
      id: Number(product.id),
    }));

    // BatchWriteItem aceita até 25 itens por chamada.
    for (let i = 0; i < items.length; i += 25) {
      await ddb.send(
        new BatchWriteCommand({
          RequestItems: {
            [table]: items
              .slice(i, i + 25)
              .map((product) => ({ PutRequest: { Item: product } })),
          },
        }),
      );
    }

    console.log(`Seed concluido: ${items.length} produtos.`);
    return { PhysicalResourceId: 'cube-keys-products-seed' };
  } catch (error) {
    console.error('Erro no seed:', error);
    throw error;
  }
};