const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');

function generateFAQPDF() {
  const docPath = path.join(__dirname, '..', '..', 'docs', 'Cube-Keys-FAQ.pdf');
  const doc = new PDFDocument({ margin: 50 });
  const stream = fs.createWriteStream(docPath);
  doc.pipe(stream);

  // Cores
  const primaryColor = '#4f46e5';
  const textColor = '#1f2937';
  const mutedColor = '#6b7280';

  // Cabeçalho
  doc.fillColor(primaryColor).fontSize(24).font('Helvetica-Bold').text('Cube Keys', { align: 'left' });
  doc.fillColor(mutedColor).fontSize(12).font('Helvetica').text('Perguntas Frequentes (FAQ) — Atendimento Oficial', { align: 'left' });
  doc.moveDown(1.5);

  const faqPath = path.join(__dirname, '..', '..', 'frontend', 'data', 'knowledge', 'faq.json');
  const faqData = JSON.parse(fs.readFileSync(faqPath, 'utf8'));

  faqData.forEach((item, index) => {
    // Pergunta
    doc.fillColor(textColor).fontSize(13).font('Helvetica-Bold').text(`${index + 1}. ${item.title}`);
    doc.moveDown(0.3);
    // Resposta
    doc.fillColor(textColor).fontSize(10).font('Helvetica').text(item.content, { indent: 15 });
    doc.moveDown(1);

    // Quebra de página se necessário
    if (doc.y > 700) {
      doc.addPage();
    }
  });

  // Rodapé simples na última página
  doc.fillColor(mutedColor).fontSize(8).font('Helvetica')
     .text('Cube Keys — Sua loja oficial de chaves digitais | Suporte: suporte@cubekeys.com.br', 50, 750, { align: 'center' });

  doc.end();
  console.log('PDF gerado com sucesso em:', docPath);
}

generateFAQPDF();
