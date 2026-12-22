// Pedidos: POST /api/orders e GET /api/orders/{orderId}
const { randomUUID } = require('node:crypto');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  PutCommand,
  GetCommand,
  BatchGetCommand,
} = require('@aws-sdk/lib-dynamodb');
const {
  EventBridgeClient,
  PutEventsCommand,
} = require('@aws-sdk/client-eventbridge');
const { createRemoteJWKSet, jwtVerify } = require('jose');

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const events = new EventBridgeClient({});
const ORDERS_TABLE = process.env.ORDERS_TABLE;
const PRODUCTS_TABLE = process.env.PRODUCTS_TABLE;
const EVENT_BUS_NAME = process.env.EVENT_BUS_NAME;
const COGNITO_USER_POOL_ID = process.env.COGNITO_USER_POOL_ID;
const COGNITO_CLIENT_ID = process.env.COGNITO_CLIENT_ID;
const AWS_REGION = process.env.AWS_REGION || 'us-east-1';

function getJwks() {
  if (!COGNITO_USER_POOL_ID) {
    throw new Error('COGNITO_USER_POOL_ID nao configurado');
  }
  const jwksUri = `https://cognito-idp.${AWS_REGION}.amazonaws.com/${COGNITO_USER_POOL_ID}/.well-known/jwks.json`;
  return createRemoteJWKSet(new URL(jwksUri));
}

let jwks;

function reply(statusCode, body) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  };
}

// Valida o JWT do Cognito no header Authorization
async function validateAuthToken(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { valid: false, error: 'Token de autorizacao ausente ou invalido', status: 401 };
  }

  if (!COGNITO_USER_POOL_ID || !COGNITO_CLIENT_ID) {
    console.error('Configuracao Cognito ausente na Lambda de pedidos');
    return { valid: false, error: 'Configuracao de autenticacao indisponivel', status: 500 };
  }

  const token = authHeader.slice(7).trim();

  try {
    if (!jwks) jwks = getJwks();
    const { payload } = await jwtVerify(token, jwks, {
      issuer: `https://cognito-idp.${AWS_REGION}.amazonaws.com/${COGNITO_USER_POOL_ID}`,
      audience: COGNITO_CLIENT_ID,
    });
    return { valid: true, payload };
  } catch (err) {
    console.error('Erro na validacao do JWT:', err.message);
    return { valid: false, error: 'Token invalido ou expirado', status: 401 };
  }
}

async function createOrder(rawBody, authPayload) {
  let body = rawBody;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return reply(400, { error: 'JSON invalido' });
    }
  }

  // Usa o email do token JWT validado, não o que o cliente envia
  const customerEmail = authPayload.email;
  const customerName = authPayload.name || authPayload['cognito:username'] || customerEmail.split('@')[0];

  const paymentMethod = body && body.paymentMethod;
  const items = body && body.items;
  const ids = Array.isArray(items) ? [...new Set(items.map(Number))] : [];

  if (!paymentMethod || ids.length === 0) {
    return reply(400, { error: 'Dados do pedido incompletos' });
  }
  if (ids.some((id) => !Number.isInteger(id))) {
    return reply(400, { error: 'IDs de produto invalidos' });
  }

  // Preco vem sempre do banco; o cliente envia somente os IDs.
  const result = await ddb.send(
    new BatchGetCommand({
      RequestItems: {
        [PRODUCTS_TABLE]: { Keys: ids.map((id) => ({ id })) },
      },
    }),
  );
  const products = result.Responses?.[PRODUCTS_TABLE] || [];
  if (products.length !== ids.length) {
    return reply(400, { error: 'Um ou mais produtos nao existem' });
  }

  const byId = new Map(products.map((product) => [product.id, product]));
  const orderItems = ids.map((id) => {
    const product = byId.get(id);
    return {
      productId: id,
      title: product.title,
      platform: product.platform,
      price: product.discountPrice || product.price,
    };
  });
  const total = orderItems.reduce((sum, item) => sum + item.price, 0);
  const orderId = randomUUID();
  const now = new Date().toISOString();

  await ddb.send(
    new PutCommand({
      TableName: ORDERS_TABLE,
      Item: {
        orderId,
        status: 'PENDING',
        customer: { name: customerName, email: customerEmail },
        paymentMethod,
        items: orderItems,
        total,
        createdAt: now,
        updatedAt: now,
      },
      ConditionExpression: 'attribute_not_exists(orderId)',
    }),
  );

  await events.send(
    new PutEventsCommand({
      Entries: [
        {
          Source: 'cube.orders',
          DetailType: 'OrderCreated',
          Detail: JSON.stringify({ orderId }),
          EventBusName: EVENT_BUS_NAME,
        },
      ],
    }),
  );

  return reply(201, { orderId, status: 'PENDING' });
}

async function getOrder(orderId, authPayload) {
  const result = await ddb.send(
    new GetCommand({ TableName: ORDERS_TABLE, Key: { orderId } }),
  );
  if (!result.Item) {
    return reply(404, { error: 'Pedido nao encontrado' });
  }

  // Verifica se o pedido pertence ao usuário autenticado (via email no token)
  if (result.Item.customer?.email !== authPayload.email) {
    return reply(403, { error: 'Acesso negado a este pedido' });
  }

  return reply(200, result.Item);
}

exports.handler = async (event) => {
  const method = event.requestContext?.http?.method || event.httpMethod || '';
  const path = event.rawPath || event.path || '';
  const authHeader = event.headers?.authorization || event.headers?.Authorization;

  try {
    // Valida o token em TODAS as rotas protegidas
    const authResult = await validateAuthToken(authHeader);
    if (!authResult.valid) {
      return reply(authResult.status, { error: authResult.error });
    }

    const authPayload = authResult.payload;

    if (method === 'POST' && /^\/api\/orders\/?$/.test(path)) {
      return await createOrder(event.body, authPayload);
    }

    if (method === 'GET') {
      const byId = path.match(/^\/api\/orders\/([^/]+)\/?$/);
      if (byId) {
        return await getOrder(decodeURIComponent(byId[1]), authPayload);
      }
    }

    return reply(404, { error: 'Rota nao encontrada' });
  } catch (error) {
    console.error('Erro em orders:', error);
    return reply(500, { error: 'Erro interno' });
  }
};