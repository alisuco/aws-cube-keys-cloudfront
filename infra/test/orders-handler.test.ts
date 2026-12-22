process.env.ORDERS_TABLE = 'Orders';
process.env.PRODUCTS_TABLE = 'Products';
process.env.EVENT_BUS_NAME = 'default';
process.env.COGNITO_USER_POOL_ID = 'us-east-1_pool';
process.env.COGNITO_CLIENT_ID = 'client-id';
process.env.AWS_REGION = 'us-east-1';

jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(() => jest.fn()),
  jwtVerify: jest.fn(async () => ({ payload: { email: 'user@example.com', name: 'Test User' } })),
}));

const mockSend = jest.fn();
jest.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: jest.fn(() => ({})) }), { virtual: true });
jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: jest.fn(() => ({ send: mockSend })) },
  PutCommand: jest.fn((x) => x),
  GetCommand: jest.fn((x) => x),
  BatchGetCommand: jest.fn((x) => x),
}), { virtual: true });
jest.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: jest.fn(() => ({ send: mockSend })),
  PutEventsCommand: jest.fn((x) => x),
}), { virtual: true });

const { handler } = require('../lib/lambdas/orders/index.js');

describe('Orders Lambda', () => {
  beforeEach(() => { mockSend.mockReset(); });

  test('retorna 401 quando Authorization está ausente', async () => {
    const res = await handler({
      requestContext: { http: { method: 'POST' } },
      rawPath: '/api/orders',
      headers: {},
      body: '{}',
    });
    expect(res.statusCode).toBe(401);
  });

  test('retorna 400 quando productIds é inválido', async () => {
    const res = await handler({
      requestContext: { http: { method: 'POST' } },
      rawPath: '/api/orders',
      headers: { authorization: 'Bearer token' },
      body: JSON.stringify({ productIds: [] }),
    });
    expect(res.statusCode).toBe(400);
  });
});
