const fs = require('fs');
const pdfParse = require('pdf-parse');

// Paste the validateATS function here
function validateATS(cvText, filePath, pageCount = 1) {
  const issues = [];
  const cleaned = cvText.replace(/\s+/g, ' ').trim();
  const charCount = cleaned.length;

  if (charCount < 150) issues.push('NO_TEXT');

  const density = charCount / pageCount;
  if (density < 400) issues.push('IMAGE_HEAVY');

  if (fs.existsSync(filePath)) {
    const stats = fs.statSync(filePath);
    const ratio = stats.size / Math.max(charCount, 1);
    console.log(`File: ${filePath}`);
    console.log(`- Size: ${stats.size} bytes`);
    console.log(`- Chars: ${charCount}`);
    console.log(`- Pages: ${pageCount}`);
    console.log(`- Ratio: ${ratio.toFixed(2)}`);
    console.log(`- Density: ${density.toFixed(2)}`);
    
    if (ratio > 300 && charCount > 0) issues.push('IMAGE_HEAVY_RATIO');
  }

  const hasContact = /(\+?\d[\d\s\-]{7,}|[\w.]+@[\w.]+\.\w+)/i.test(cvText); 
  const hasSection = /(experience|education|skills|summary|profile|خبرة|تعليم|مهارات|نبذة|سيرة)/i.test(cvText);
  if (!hasContact) issues.push('NO_CONTACT');
  if (!hasSection) issues.push('NO_SECTIONS');

  const gibberishRatio = (cvText.match(/[^\x20-\x7E\n\r\t\u0600-\u06FF]/g) || []).length / Math.max(cvText.length, 1);
  if (gibberishRatio > 0.20) issues.push('ENCODING_ISSUES'); 

  return issues;
}

async function testFiles() {
  const files = [
    'uploads/1778936892545-570364707.pdf',
    'uploads/1778937235197-248881839.pdf'
  ];

  for (const f of files) {
    try {
      const dataBuffer = fs.readFileSync(f);
      const data = await pdfParse(dataBuffer);
      const issues = validateATS(data.text, f, data.numpages);
      console.log(`- Issues: ${issues.join(', ') || 'NONE'}`);
      console.log('---');
    } catch (e) {
      console.error(`Error testing ${f}:`, e.message);
    }
  }
}

testFiles();
