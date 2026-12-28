// Sincroniza documentos de origem para a Bedrock Knowledge Base (S3 Vectors).
// Gera arquivos JSON (conteúdo do chunk) + sidecars .metadata.json (atributos de filtro)
// no bucket S3 de fontes da KB: documents/products/<id>.json e documents/knowledge/<id>.json
//
// Uso: npx tsx scripts/sync-kb-docs.ts <BUCKET_NAME> [REGION=us-east-1]
import * as fs from 'fs';
import * as path from 'path';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

const bucket = process.argv[2];
const region = process.env.AWS_REGION || 'us-east-1';
if (!bucket) {
  console.error('Uso: npx tsx scripts/sync-kb-docs.ts <BUCKET_NAME> [REGION=us-east-1]');
  process.exit(1);
}

const s3 = new S3Client({ region });

async function putJson(key: string, obj: any, metadata?: Record<string, string>) {
  const body = JSON.stringify(obj, null, 2);
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: body,
    ContentType: 'application/json; charset=utf-8',
    Metadata: metadata,
  }));
  console.log(`  - s3://${bucket}/${key}`);
}

// O Bedrock KB exige o wrapper "metadataAttributes" no sidecar .metadata.json
// e rejeita valores de atributo vazios.
async function putMetadata(docKey: string, attributes: Record<string, string>) {
  const metadataAttributes = Object.fromEntries(
    Object.entries(attributes).filter(([, value]) => value !== '' && value != null),
  );
  await putJson(`${docKey}.metadata.json`, { metadataAttributes });
}

async function main() {
  // 1) Produtos (fonte: infra/data/products.json, já limpo sem embeddings)
  const productsPath = path.join(__dirname, '..', 'data', 'products.json');
  const products = JSON.parse(fs.readFileSync(productsPath, 'utf8')) as Array<any>;

  console.log(`Sincronizando ${products.length} produtos para s3://${bucket}/documents/products/ ...`);
  for (const p of products) {
    const docKey = `documents/products/${p.id}.json`;
    const content = {
      id: p.id,
      title: p.title,
      category: p.category,
      platform: p.platform,
      price: p.price,
      discountPrice: p.discountPrice,
      descriptionRich: p.descriptionRich,
      description: p.description,
      tags: p.tags || [],
      image: p.image || '',
      url: p.url || '',
      // Texto natural para melhorar embedding/relevância sem mudar o contrato da API
      text: `${p.title}. Categoria: ${p.category || ''}. Plataforma: ${p.platform || ''}. Tags: ${(p.tags || []).join(', ')}. ${p.descriptionRich || p.description || ''}`,
    };
    await putJson(docKey, content);

    // Sidecar de metadados (atributos de filtro da KB, não embutidos no embedding)
    await putMetadata(docKey, {
      docType: 'product',
      productId: String(p.id),
      title: p.title,
      category: p.category || '',
      platform: p.platform || '',
      price: String(p.price ?? ''),
      discountPrice: String(p.discountPrice ?? ''),
      descriptionRich: p.descriptionRich || '',
      tags: JSON.stringify(p.tags || []),
      image: p.image || '',
      url: p.url || '',
      source: 'catalog',
    });
  }

  // 2) Base de conhecimento / FAQ (fonte: frontend/data/knowledge/faq.json)
  const faqPath = path.join(__dirname, '..', '..', 'frontend', 'data', 'knowledge', 'faq.json');
  const faqs = JSON.parse(fs.readFileSync(faqPath, 'utf8')) as Array<any>;

  console.log(`Sincronizando ${faqs.length} documentos de conhecimento para s3://${bucket}/documents/knowledge/ ...`);
  for (const doc of faqs) {
    const docKey = `documents/knowledge/${doc.id}.json`;
    const content = {
      id: doc.id,
      type: doc.type || 'faq',
      title: doc.title,
      content: doc.content,
      tags: doc.tags || [],
    };
    await putJson(docKey, content);

    await putMetadata(docKey, {
      docType: 'faq',
      type: doc.type || 'faq',
      productId: '',
      title: doc.title,
      category: '',
      platform: '',
      price: '',
      discountPrice: '',
      descriptionRich: '',
      tags: JSON.stringify(doc.tags || []),
      source: 'knowledge',
    });
  }

  console.log('\nSincronização concluída. Dispare StartIngestionJob para indexar os documentos.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
