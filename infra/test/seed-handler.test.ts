const mockSend = jest.fn();

jest.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: jest.fn(() => ({})) }), { virtual: true });
jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: jest.fn(() => ({ send: mockSend })) },
  BatchWriteCommand: jest.fn((x) => ({ __cmd: 'BatchWrite', input: x })),
}), { virtual: true });

const { handler } = require('../lib/lambdas/seed/index.js');

describe('Seed Lambda', () => {
  beforeEach(() => {
    mockSend.mockReset();
  });

  test('não grava nada na exclusão do custom resource', async () => {
    const res = await handler({ RequestType: 'Delete' });
    expect(res.PhysicalResourceId).toBe('cube-keys-products-seed');
    expect(mockSend).not.toHaveBeenCalled();
  });

  test('converte id para número e grava produtos recebidos como string', async () => {
    const products = JSON.stringify([
      { id: '1', title: 'Cyberpunk 2077' },
      { id: '2', title: 'Elden Ring' },
    ]);
    const res = await handler({
      RequestType: 'Create',
      ResourceProperties: { TableName: 'ProductsTest', Products: products },
    });

    expect(res.PhysicalResourceId).toBe('cube-keys-products-seed');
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
    const products = Array.from({ length: 30 }, (_, i) => ({ id: i + 1 }));
    await handler({
      RequestType: 'Update',
      ResourceProperties: { TableName: 'ProductsTest', Products: products },
    });

    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[0][0].input.RequestItems.ProductsTest).toHaveLength(25);
    expect(mockSend.mock.calls[1][0].input.RequestItems.ProductsTest).toHaveLength(5);
  });
});
