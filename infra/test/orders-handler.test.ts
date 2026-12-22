process.env.ORDERS_TABLE = 'OrdersTest';
process.env.PRODUCTS_TABLE = 'ProductsTest';
process.env.EVENT_BUS_NAME = 'default';
process.env.COGNITO_USER_POOL_ID = 'us-east-1_pool';
process.env.COGNITO_CLIENT_ID = 'client-id';
process.env.AWS_REGION = 'us-east-1';

jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(() => jest.fn()),
  jwtVerify: jest.fn(async () => ({
    payload: { email: 'user@example.com', name: 'Test User' },
  })),
}));

const mockSend = jest.fn();
let sendByCommand: Record<string, (input: any) => any> = {};

jest.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: jest.fn(() => ({})) }), { virtual: true });
jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: jest.fn(() => ({ send: mockSend })) },
  PutCommand: jest.fn((x) => ({ __cmd: 'Put', input: x })),
  GetCommand: jest.fn((x) => ({ __cmd: 'Get', input: x })),
  BatchGetCommand: jest.fn((x) => ({ __cmd: 'BatchGet', input: x })),
}), { virtual: true });
jest.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: jest.fn(() => ({ send: mockSend })),
  PutEventsCommand: jest.fn((x) => ({ __cmd: 'PutEvents', input: x })),
}), { virtual: true });

const jose = require('jose');
const { handler } = require('../lib/lambdas/orders/index.js');

const AUTH = { authorization: 'Bearer valid-token' };

function request(overrides: any = {}) {
  return {
    requestContext: { http: { method: 'POST' } },
    rawPath: '/api/orders',
    headers: AUTH,
    body: JSON.stringify({ paymentMethod: 'pix', items: [1, 2] }),
    ...overrides,
  };
}

const catalog = [
  { id: 1, title: 'Cyberpunk 2077', platform: 'PC', price: 100, discountPrice: 80 },
  { id: 2, title: 'Elden Ring', platform: 'PC', price: 200 },
];

describe('Orders Lambda', () => {
  beforeEach(() => {
    mockSend.mockReset();
    sendByCommand = {};
    mockSend.mockImplementation(async (cmd: any) =>
      sendByCommand[cmd.__cmd] ? sendByCommand[cmd.__cmd](cmd.input) : {},
    );
    jose.jwtVerify.mockReset();
    jose.jwtVerify.mockImplementation(async () => ({
      payload: { email: 'user@example.com', name: 'Test User' },
    }));
    jose.createRemoteJWKSet.mockClear();
  });

  test('retorna 401 quando Authorization está ausente', async () => {
    const res = await handler(request({ headers: {} }));
    expect(res.statusCode).toBe(401);
    expect(jose.jwtVerify).not.toHaveBeenCalled();
  });

  test('retorna 401 quando o header não usa Bearer', async () => {
    const res = await handler(request({ headers: { authorization: 'Basic abc' } }));
    expect(res.statusCode).toBe(401);
  });

  test('retorna 401 quando o JWT é inválido ou expirado', async () => {
    jose.jwtVerify.mockRejectedValueOnce(new Error('expired'));
    const res = await handler(request());
    expect(res.statusCode).toBe(401);
  });

  test('valida issuer e audience do Cognito ao conferir o token', async () => {
    sendByCommand.BatchGet = () => ({ Responses: { ProductsTest: catalog } });
    await handler(request());
    expect(jose.jwtVerify).toHaveBeenCalledWith(
      'valid-token',
      expect.any(Function),
      {
        issuer: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_pool',
        audience: 'client-id',
      },
    );
  });

  test('retorna 500 controlado quando a configuração do Cognito está ausente', async () => {
    const savedPool = process.env.COGNITO_USER_POOL_ID;
    const savedClient = process.env.COGNITO_CLIENT_ID;
    delete process.env.COGNITO_USER_POOL_ID;
    delete process.env.COGNITO_CLIENT_ID;
    try {
      let isolated: any;
      jest.isolateModules(() => {
        isolated = require('../lib/lambdas/orders/index.js');
      });
      const res = await isolated.handler(request());
      expect(res.statusCode).toBe(500);
      expect(JSON.parse(res.body).error).toMatch(/autenticacao indisponivel/);
      expect(jose.jwtVerify).not.toHaveBeenCalled();
    } finally {
      process.env.COGNITO_USER_POOL_ID = savedPool;
      process.env.COGNITO_CLIENT_ID = savedClient;
    }
  });

  test('retorna 400 quando o JSON é inválido', async () => {
    const res = await handler(request({ body: '{invalid' }));
    expect(res.statusCode).toBe(400);
  });

  test('retorna 400 quando paymentMethod ou items estão ausentes', async () => {
    const res = await handler(request({ body: JSON.stringify({ paymentMethod: 'pix', items: [] }) }));
    expect(res.statusCode).toBe(400);
    const res2 = await handler(request({ body: JSON.stringify({ items: [1] }) }));
    expect(res2.statusCode).toBe(400);
  });

  test('retorna 400 quando há IDs de produto não inteiros', async () => {
    const res = await handler(request({ body: JSON.stringify({ paymentMethod: 'pix', items: ['abc'] }) }));
    expect(res.statusCode).toBe(400);
  });

  test('retorna 400 quando um produto não existe', async () => {
    sendByCommand.BatchGet = () => ({ Responses: { ProductsTest: [catalog[0]] } });
    const res = await handler(request());
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toMatch(/nao existem/);
  });

  test('cria pedido PENDING com preço do banco e publica OrderCreated', async () => {
    sendByCommand.BatchGet = (input) => {
      expect(input.RequestItems.ProductsTest.Keys).toEqual([{ id: 1 }, { id: 2 }]);
      return { Responses: { ProductsTest: catalog } };
    };

    let savedItem: any;
    sendByCommand.Put = (input) => {
      savedItem = input.Item;
      return {};
    };

    let publishedEntry: any;
    sendByCommand.PutEvents = (input) => {
      publishedEntry = input.Entries[0];
      return {};
    };

    const res = await handler(request());
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.status).toBe('PENDING');
    expect(savedItem.orderId).toBe(body.orderId);
    expect(savedItem.status).toBe('PENDING');
    expect(savedItem.customer).toEqual({ name: 'Test User', email: 'user@example.com' });
    expect(savedItem.paymentMethod).toBe('pix');
    expect(savedItem.total).toBe(280);
    expect(savedItem.items).toEqual([
      { productId: 1, title: 'Cyberpunk 2077', platform: 'PC', price: 80 },
      { productId: 2, title: 'Elden Ring', platform: 'PC', price: 200 },
    ]);
    expect(publishedEntry).toMatchObject({
      Source: 'cube.orders',
      DetailType: 'OrderCreated',
      EventBusName: 'default',
      Detail: JSON.stringify({ orderId: body.orderId }),
    });
  });

  test('retorna 200 ao consultar pedido do próprio usuário', async () => {
    const order = { orderId: 'order-1', status: 'COMPLETED', customer: { email: 'user@example.com' } };
    sendByCommand.Get = () => ({ Item: order });
    const res = await handler(request({
      requestContext: { http: { method: 'GET' } },
      rawPath: '/api/orders/order-1',
    }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual(order);
  });

  test('retorna 403 ao consultar pedido de outro usuário', async () => {
    sendByCommand.Get = () => ({
      Item: { orderId: 'order-1', customer: { email: 'outro@example.com' } },
    });
    const res = await handler(request({
      requestContext: { http: { method: 'GET' } },
      rawPath: '/api/orders/order-1',
    }));
    expect(res.statusCode).toBe(403);
  });

  test('retorna 404 quando o pedido não existe', async () => {
    sendByCommand.Get = () => ({});
    const res = await handler(request({
      requestContext: { http: { method: 'GET' } },
      rawPath: '/api/orders/inexistente',
    }));
    expect(res.statusCode).toBe(404);
  });

  test('retorna 404 para rota desconhecida', async () => {
    const res = await handler(request({ rawPath: '/api/outra' }));
    expect(res.statusCode).toBe(404);
  });

  test('retorna 500 quando o DynamoDB falha', async () => {
    mockSend.mockRejectedValueOnce(new Error('DynamoDB indisponivel'));
    const res = await handler(request());
    expect(res.statusCode).toBe(500);
  });
});
