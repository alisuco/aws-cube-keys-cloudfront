const mockSend = jest.fn();
const mockS3Send = jest.fn();

jest.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: jest.fn(() => ({})) }), { virtual: true });
jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: jest.fn(() => ({ send: mockSend })) },
  BatchWriteCommand: jest.fn((x) => ({ __cmd: 'BatchWrite', input: x })),
}), { virtual: true });
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn(() => ({ send: mockS3Send })),
  GetObjectCommand: jest.fn((x) => ({ __cmd: 'GetObject', input: x })),
}), { virtual: true });

const { handler } = require('../lib/lambdas/seed/index.js');

describe('Seed Lambda', () => {
  beforeEach(() => {
    mockSend.mockReset();
    mockS3Send.mockReset();
    process.env.CATALOG_BUCKET = 'test-catalog-bucket';
    process.env.CATALOG_KEY = 'products.json';
    process.env.PRODUCTS_TABLE = 'ProductsTest';
  });

  afterEach(() => {
    delete process.env.CATALOG_BUCKET;
    delete process.env.CATALOG_KEY;
    delete process.env.PRODUCTS_TABLE;
  });

  test('não grava nada na exclusão do custom resource', async () => {
    const res = await handler({ RequestType: 'Delete' });
    expect(res.PhysicalResourceId).toBe('cube-keys-products-seed');
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  test('converte id para número e grava produtos lidos do S3', async () => {
    const mockProducts = [
      { id: '1', title: 'Cyberpunk 2077' },
      { id: '2', title: 'Elden Ring' },
    ];
    mockS3Send.mockResolvedValueOnce({
      Body: { transformToString: async () => JSON.stringify(mockProducts) },
    });

    const res = await handler({ RequestType: 'Create' });

    expect(res.PhysicalResourceId).toBe('cube-keys-products-seed');
    expect(mockS3Send).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][0]).toEqual({
      __cmd: 'BatchWrite',
      input: {
        RequestItems: {
          ProductsTest: [
            { PutRequest: { Item: { id: 1, title: 'Cyberpunk 2077' } } },
            { PutRequest: { Item: { id: 2, title: 'Elden Ring' } } },
          ],
        },
      },
    });
  });

  test('divide a escrita em lotes de até 25 itens', async () => {
    const mockProducts = Array.from({ length: 30 }, (_, i) => ({ id: i + 1 }));
    mockS3Send.mockResolvedValueOnce({
      Body: { transformToString: async () => JSON.stringify(mockProducts) },
    });

    await handler({ RequestType: 'Update' });

    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[0][0].input.RequestItems.ProductsTest).toHaveLength(25);
    expect(mockSend.mock.calls[1][0].input.RequestItems.ProductsTest).toHaveLength(5);
  });

  test('lança erro se S3 falhar', async () => {
    mockS3Send.mockRejectedValueOnce(new Error('S3 error'));
    await expect(handler({ RequestType: 'Create' })).rejects.toThrow('S3 error');
  });
});