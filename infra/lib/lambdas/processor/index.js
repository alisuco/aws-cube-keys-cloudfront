// Processor: consome OrderCreated, gera chaves, atualiza o pedido e envia por SES.
const { randomBytes } = require('node:crypto');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  GetCommand,
  UpdateCommand,
} = require('@aws-sdk/lib-dynamodb');
const { SESClient, SendEmailCommand } = require('@aws-sdk/client-ses');

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const ses = new SESClient({});
const ORDERS_TABLE = process.env.ORDERS_TABLE;
const SENDER_EMAIL = process.env.SENDER_EMAIL || '';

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

  // Destinatario e o e-mail autenticado do comprador gravado no pedido.
  // Em producao o SES entrega a qualquer endereco; nenhuma lista de verificados e aplicada aqui.
  const recipient = current.Item.customer && current.Item.customer.email;
  if (!SENDER_EMAIL || !recipient) {
    console.error(`Pedido ${orderId}: remetente ou destinatario ausente; pulando envio`);
    return;
  }

  const lines = items
    .map((item) => `${item.title} (${item.platform}): ${item.key}`)
    .join('\n');
  try {
    await ses.send(
      new SendEmailCommand({
        Source: SENDER_EMAIL,
        Destination: { ToAddresses: [recipient] },
        Message: {
          Subject: { Data: `Cube Keys - Pedido ${orderId}: suas chaves` },
          Body: {
            Text: {
              Data: `Pedido ${orderId}\n\nObrigado pela compra! Seguem as chaves do seu pedido:\n\n${lines}\n\nElas tambem estao disponiveis no resumo do pedido na loja.`,
            },
          },
        },
      }),
    );
  } catch (error) {
    // Nao relanca: o pedido ja esta COMPLETED e as chaves estao no GET.
    console.error(`Pedido ${orderId}: falha ao enviar e-mail:`, error);
  }

  console.log(`Pedido ${orderId} processado com sucesso. Chaves geradas.`);
};
