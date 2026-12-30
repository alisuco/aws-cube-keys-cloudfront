process.env.ORDERS_TABLE = 'OrdersTest';
process.env.SENDER_EMAIL = 'remetente@teste.com';

const mockSend = jest.fn();
const mockSesSend = jest.fn();

jest.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: jest.fn(() => ({})) }), { virtual: true });
jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: jest.fn(() => ({ send: mockSend })) },
  GetCommand: jest.fn((x) => ({ __cmd: 'Get', input: x })),
  UpdateCommand: jest.fn((x) => ({ __cmd: 'Update', input: x })),
}), { virtual: true });
jest.mock('@aws-sdk/client-ses', () => ({
  SESClient: jest.fn(() => ({ send: mockSesSend })),
  SendEmailCommand: jest.fn((x) => ({ __cmd: 'SendEmail', input: x })),
}), { virtual: true });

const { handler } = require('../lib/lambdas/processor/index.js');

describe('Processor Lambda', () => {
  beforeEach(() => {
    mockSend.mockReset();
    mockSesSend.mockReset();
    mockSesSend.mockResolvedValue({});
  });

  test('gera chaves, marca COMPLETED e envia e-mail ao comprador', async () => {
    const order = {
      orderId: 'order-1',
      status: 'PENDING',
      customer: { name: 'Ana', email: 'compradora@teste.com' },
      items: [{ productId: 1, title: 'Cyberpunk 2077', platform: 'Steam', price: 80 }],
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
    const key = update.input.ExpressionAttributeValues[':items'][0].key;
    expect(key).toMatch(/^[0-9A-F]{5}-[0-9A-F]{5}-[0-9A-F]{5}$/);

    expect(mockSesSend).toHaveBeenCalledTimes(1);
    const email = mockSesSend.mock.calls[0][0];
    expect(email.__cmd).toBe('SendEmail');
    expect(email.input.Source).toBe('remetente@teste.com');
    expect(email.input.Destination.ToAddresses).toEqual(['compradora@teste.com']);
    expect(email.input.Message.Subject.Data).toContain('Cube Keys');
    expect(email.input.Message.Body.Text.Data).toContain('Pedido order-1');
    expect(email.input.Message.Body.Text.Data).toContain(`Cyberpunk 2077 (Steam): ${key}`);
  });

  test('não reprocesa pedido já COMPLETED nem reenvia e-mail', async () => {
    mockSend.mockResolvedValueOnce({ Item: { orderId: 'order-1', status: 'COMPLETED', items: [] } });
    await handler({ detail: { orderId: 'order-1' } });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSesSend).not.toHaveBeenCalled();
  });

  test('não falha o pedido se o SES rejeitar o envio', async () => {
    const order = {
      orderId: 'order-2',
      status: 'PENDING',
      customer: { email: 'nao-verificado@teste.com' },
      items: [{ productId: 2, title: 'Forza Horizon 5', platform: 'Steam' }],
    };
    mockSend
      .mockResolvedValueOnce({ Item: order })
      .mockResolvedValueOnce({});
    mockSesSend.mockRejectedValueOnce(new Error('MessageRejected'));

    await expect(handler({ detail: { orderId: 'order-2' } })).resolves.toBeUndefined();
    expect(mockSend.mock.calls[1][0].input.ExpressionAttributeValues[':status']).toBe('COMPLETED');
    expect(mockSesSend).toHaveBeenCalledTimes(1);
  });

  test('não envia e-mail quando o destinatário está ausente', async () => {
    const order = {
      orderId: 'order-3',
      status: 'PENDING',
      items: [{ productId: 3, title: 'GTA V', platform: 'Steam' }],
    };
    mockSend
      .mockResolvedValueOnce({ Item: order })
      .mockResolvedValueOnce({});

    await handler({ detail: { orderId: 'order-3' } });
    expect(mockSesSend).not.toHaveBeenCalled();
  });

  test('ignora evento sem orderId', async () => {
    await handler({ detail: {} });
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockSesSend).not.toHaveBeenCalled();
  });

  test('ignora pedido inexistente', async () => {
    mockSend.mockResolvedValueOnce({});
    await handler({ detail: { orderId: 'missing' } });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSesSend).not.toHaveBeenCalled();
  });
});
