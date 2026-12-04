// Processor: consome OrderCreated, gera chaves e atualiza o pedido.
const { randomBytes } = require('node:crypto');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  GetCommand,
  UpdateCommand,
} = require('@aws-sdk/lib-dynamodb');

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const ORDERS_TABLE = process.env.ORDERS_TABLE;

function generateKey() {
  const chunk = () => randomBytes(3).toString('hex').toUpperCase().slice(0, 5);
  return `${chunk()}-${chunk()}-${chunk()}`;
}

exports.handler = async (event) => {
  const orderId = event.detail && event.detail.orderId;
  if (!orderId) {
    console.error('Evento sem orderId:', JSON.stringify(event));
    return;
  }

  const current = await ddb.send(
    new GetCommand({ TableName: ORDERS_TABLE, Key: { orderId } }),
  );
  if (!current.Item) {
    console.error(`Pedido ${orderId} nao encontrado`);
    return;
  }
  if (current.Item.status === 'COMPLETED') {
    console.log(`Pedido ${orderId} ja processado`);
    return;
  }

  const items = (current.Item.items || []).map((item) => ({
    ...item,
    key: generateKey(),
  }));

  await ddb.send(
    new UpdateCommand({
      TableName: ORDERS_TABLE,
      Key: { orderId },
      UpdateExpression:
        'SET #status = :status, #items = :items, updatedAt = :updatedAt',
      ExpressionAttributeNames: {
        '#status': 'status',
        '#items': 'items',
      },
      ExpressionAttributeValues: {
        ':status': 'COMPLETED',
        ':items': items,
        ':updatedAt': new Date().toISOString(),
      },
    }),
  );

  console.log(`Pedido ${orderId} processado com sucesso. Chaves geradas.`);
};
