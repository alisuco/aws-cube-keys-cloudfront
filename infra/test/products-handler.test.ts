process.env.PRODUCTS_TABLE = 'ProductsTest';

const mockSend = jest.fn();

jest.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: jest.fn(() => ({})) }), { virtual: true });
jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: jest.fn(() => ({ send: mockSend })) },
  GetCommand: jest.fn((x) => ({ __cmd: 'Get', input: x })),
  ScanCommand: jest.fn((x) => ({ __cmd: 'Scan', input: x })),
}), { virtual: true });

const { handler } = require('../lib/lambdas/products/index.js');

describe('Products Lambda', () => {
  beforeEach(() => {
    mockSend.mockReset();
  });

  test('lista o catálogo ordenado por id', async () => {
    mockSend.mockResolvedValueOnce({
      Items: [{ id: 2, title: 'B' }, { id: 1, title: 'A' }],
    });
    const res = await handler({ rawPath: '/api/products' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).map((p: any) => p.id)).toEqual([1, 2]);
    expect(mockSend).toHaveBeenCalledWith({ __cmd: 'Scan', input: { TableName: 'ProductsTest' } });
  });

  test('retorna um produto por id', async () => {
    const item = { id: 7, title: 'Cyberpunk 2077' };
    mockSend.mockResolvedValueOnce({ Item: item });
    const res = await handler({ rawPath: '/api/products/7' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual(item);
    expect(mockSend).toHaveBeenCalledWith({
      __cmd: 'Get',
      input: { TableName: 'ProductsTest', Key: { id: 7 } },
    });
  });

  test('retorna 400 para id não inteiro', async () => {
    const res = await handler({ rawPath: '/api/products/abc' });
    expect(res.statusCode).toBe(400);
    expect(mockSend).not.toHaveBeenCalled();
  });

  test('retorna 404 quando o produto não existe', async () => {
    mockSend.mockResolvedValueOnce({});
    const res = await handler({ rawPath: '/api/products/99' });
    expect(res.statusCode).toBe(404);
  });

  test('retorna 404 para rota desconhecida', async () => {
    const res = await handler({ rawPath: '/api/outra' });
    expect(res.statusCode).toBe(404);
  });

  test('retorna 500 quando o DynamoDB falha', async () => {
    mockSend.mockRejectedValueOnce(new Error('DynamoDB indisponivel'));
    const res = await handler({ rawPath: '/api/products' });
    expect(res.statusCode).toBe(500);
  });
});
