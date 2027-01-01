const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const BOOKINGS_FILE = path.join(DATA_DIR, 'bookings.json');
const PRODUCTS_FILE = path.join(DATA_DIR, 'products.json');
const MAX_BODY_BYTES = 16 * 1024;
const SERVICES = new Set(['exam', 'cleaning', 'braces']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, statusCode, message) {
  res.writeHead(statusCode, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(message);
}

function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempFile = `${filePath}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(data, null, 2));
  fs.renameSync(tempFile, filePath);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body-too-large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('invalid-json'));
      }
    });
    req.on('error', reject);
  });
}

function validateBooking(input) {
  const errors = [];
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const phone = typeof input.phone === 'string' ? input.phone.trim() : '';
  const service = typeof input.service === 'string' ? input.service : '';
  const date = typeof input.date === 'string' ? input.date : '';

  if (name.length < 2 || name.length > 80) {
    errors.push('الاسم الكامل مطلوب (من ٢ حرفين على الأقل)');
  }

  const digits = phone.replace(/[\s-]/g, '');
  if (!/^\d{10,15}$/.test(digits)) {
    errors.push('رقم التليفون غير صحيح');
  }

  if (!SERVICES.has(service)) {
    errors.push('اختر خدمة صحيحة');
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    errors.push('اختر تاريخ صحيح');
  } else {
    const selected = new Date(`${date}T00:00:00`);
    if (Number.isNaN(selected.getTime())) {
      errors.push('التاريخ غير صحيح');
    } else {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (selected < today) {
        errors.push('التاريخ لازم يكون من اليوم أو بعده');
      }
    }
  }

  if (errors.length > 0) return { errors };
  return { value: { name, phone: digits, service, date } };
}

async function handleApi(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/products') {
    return sendJson(res, 200, readJsonFile(PRODUCTS_FILE, []));
  }

  if (req.method === 'GET' && pathname === '/api/bookings') {
    const token = process.env.ADMIN_TOKEN;
    if (!token || req.headers['x-admin-token'] !== token) {
      return sendJson(res, 403, { error: 'مطلوب توكن إدارة' });
    }
    const bookings = readJsonFile(BOOKINGS_FILE, []);
    return sendJson(res, 200, bookings.slice().reverse());
  }

  if (req.method === 'POST' && pathname === '/api/bookings') {
    let input;
    try {
      input = await readBody(req);
    } catch (err) {
      const status = err.message === 'body-too-large' ? 413 : 400;
      return sendJson(res, status, { error: 'البيانات المُرسلة غير صحيحة' });
    }
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return sendJson(res, 400, { error: 'البيانات المُرسلة غير صحيحة' });
    }

    const result = validateBooking(input);
    if (result.errors) return sendJson(res, 400, { errors: result.errors });

    const booking = {
      id: crypto.randomUUID(),
      ...result.value,
      createdAt: new Date().toISOString(),
    };

    const bookings = readJsonFile(BOOKINGS_FILE, []);
    bookings.push(booking);
    writeJsonFile(BOOKINGS_FILE, bookings);

    return sendJson(res, 201, { ok: true, booking });
  }

  return sendJson(res, 404, { error: 'النقطة غير موجودة' });
}

function serveFile(res, pathname) {
  const filePath = path.normalize(path.join(ROOT, pathname));
  if (!filePath.startsWith(ROOT + path.sep)) {
    return sendText(res, 404, 'Not Found');
  }
  fs.readFile(filePath, (err, content) => {
    if (err) return sendText(res, 404, 'Not Found');
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  });
}

function serveStatic(res, pathname) {
  if (
    pathname.startsWith('/data/') ||
    pathname === '/server.js' ||
    pathname === '/package.json' ||
    pathname.startsWith('/.git/')
  ) {
    return sendText(res, 404, 'Not Found');
  }
  if (pathname === '/') {
    return serveFile(res, '/index.html');
  }
  return serveFile(res, pathname);
}

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    return sendText(res, 400, 'Bad Request');
  }

  if (pathname === '/health') {
    return sendJson(res, 200, { status: 'ok' });
  }

  if (pathname.startsWith('/api/')) {
    handleApi(req, res, pathname).catch(() => sendJson(res, 500, { error: 'خطأ داخلي' }));
    return;
  }

  serveStatic(res, pathname);
});

const PORT = Number(process.env.PORT) || 3000;
server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});