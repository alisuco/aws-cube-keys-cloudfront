import * as fs from 'fs';
import * as path from 'path';

describe('Catalogo fonte (infra/data/products.json)', () => {
  const products = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'data', 'products.json'), 'utf8'),
  );

  test('nao armazena embeddings locais (vetores ficam no S3 Vectors / Bedrock)', () => {
    expect(Array.isArray(products)).toBe(true);
    expect(products.length).toBeGreaterThan(0);
    for (const product of products) {
      expect(product).not.toHaveProperty('embedding');
    }
  });

  test('mantem metadados comerciais e de IA usados para indexacao na AWS', () => {
    for (const product of products) {
      expect(typeof product.id).toBe('number');
      expect(typeof product.title).toBe('string');
      expect(typeof product.descriptionRich).toBe('string');
      expect(Array.isArray(product.tags)).toBe(true);
    }
  });

  test('categoria Corrida contem apenas jogos de corrida', () => {
    const corrida = products.filter((p: any) => p.category === 'Corrida').map((p: any) => p.title);
    expect(corrida).toEqual(['Forza Horizon 5']);
  });
});
