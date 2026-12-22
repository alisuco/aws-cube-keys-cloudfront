process.env.ORDERS_TABLE = 'OrdersTest';

const mockSend = jest.fn();

jest.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: jest.fn(() => ({})) }), { virtual: true });
jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: jest.fn(() => ({ send: mockSend })) },
  GetCommand: jest.fn((x) => ({ __cmd: 'Get', input: x })),
  UpdateCommand: jest.fn((x) => ({ __cmd: 'Update', input: x })),
}), { virtual: true });

const { handler } = require('../lib/lambdas/processor/index.js');

describe('Processor Lambda', () => {
  beforeEach(() => {
    mockSend.mockReset();
  });

  test('gera chaves e marca o pedido como COMPLETED', async () => {
    const order = {
      orderId: 'order-1',
      status: 'PENDING',
      items: [{ productId: 1, title: 'Cyberpunk 2077', price: 80 }],
    };
    mockSend
      .mockResolvedValueOnce({ Item: order })
      .mockResolvedValueOnce({});

    await handler({ detail: { orderId: 'order-1' } });

    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[0][0]).toEqual({
      __cmd: 'Get',
      input: { TableName: 'OrdersTest', Key: { orderId: 'order-1' } },
    });
    const update = mockSend.mock.calls[1][0];
    expect(update.__cmd).toBe('Update');
    expect(update.input.Key).toEqual({ orderId: 'order-1' });
    expect(update.input.ExpressionAttributeValues[':status']).toBe('COMPLETED');
    expect(update.input.ExpressionAttributeValues[':items']).toHaveLength(1);
    expect(update.input.ExpressionAttributeValues[':items'][0].key).toMatch(/^[0-9A-F]{5}-[0-9A-F]{5}-[0-9A-F]{5}$/);
  });

  test('ignora evento sem orderId', async () => {
    await handler({ detail: {} });
    expect(mockSend).not.toHaveBeenCalled();
  });

  test('ignora pedido inexistente', async () => {
    mockSend.mockResolvedValueOnce({});
    await handler({ detail: { orderId: 'missing' } });
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  test('não reprocesa pedido já COMPLETED', async () => {
    mockSend.mockResolvedValueOnce({ Item: { orderId: 'order-1', status: 'COMPLETED', items: [] } });
    await handler({ detail: { orderId: 'order-1' } });
    expect(mockSend).toHaveBeenCalledTimes(1);
  });
});
