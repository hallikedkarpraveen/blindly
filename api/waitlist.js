import crypto from 'crypto';

const WAITLIST_SECRET = process.env.WAITLIST_SECRET || '';
const META_PIXEL_ID = process.env.META_PIXEL_ID || '1715325526899548';
const META_CAPI_ACCESS_TOKEN = process.env.META_CAPI_ACCESS_TOKEN || '';

function sha256(val) {
  if (!val || typeof val !== 'string') return undefined;
  const cleaned = val.trim().toLowerCase();
  if (!cleaned) return undefined;
  return crypto.createHash('sha256').update(cleaned, 'utf8').digest('hex');
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  cookieHeader.split(';').forEach((pair) => {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  });
  return out;
}

async function sendMetaCapiEvents({
  baseEventId,
  isEmail,
  contact,
  normalizedPhone,
  gender,
  city,
  region,
  country,
  clientIp,
  userAgent,
  pageUrl,
  source,
  waitlistNum,
  fbp,
  fbc
}) {
  if (!META_CAPI_ACCESS_TOKEN || !META_PIXEL_ID) return;

  const userData = {};
  if (isEmail && contact) {
    userData.em = [sha256(contact)];
    userData.external_id = [sha256(contact)];
  } else if (normalizedPhone) {
    userData.ph = [sha256(normalizedPhone)];
    userData.external_id = [sha256(normalizedPhone)];
  }
  if (gender === 'Woman') userData.ge = [sha256('f')];
  else if (gender === 'Man') userData.ge = [sha256('m')];

  if (city) {
    const cleanCity = city.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (cleanCity) userData.ct = [sha256(cleanCity)];
  }
  if (region) {
    const cleanRegion = region.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (cleanRegion) userData.st = [sha256(cleanRegion)];
  }
  if (country) {
    const cleanCountry = (country.toLowerCase() === 'india' || country.toLowerCase() === 'in')
      ? 'in'
      : country.toLowerCase().slice(0, 2);
    if (cleanCountry) userData.country = [sha256(cleanCountry)];
  }
  if (clientIp) userData.client_ip_address = clientIp;
  if (userAgent) userData.client_user_agent = userAgent;
  if (fbp) userData.fbp = fbp;
  if (fbc) userData.fbc = fbc;

  const eventTime = Math.floor(Date.now() / 1000);
  const customData = {
    content_name: 'Bangalore Beta Waitlist',
    status: 'completed',
    source: source || 'Bangalore Beta',
    waitlist_number: waitlistNum
  };

  const payload = {
    data: [
      {
        event_name: 'CompleteRegistration',
        event_time: eventTime,
        event_id: `${baseEventId}_reg`,
        action_source: 'website',
        event_source_url: pageUrl || 'https://blindly.date/',
        user_data: userData,
        custom_data: customData
      },
      {
        event_name: 'Lead',
        event_time: eventTime,
        event_id: `${baseEventId}_lead`,
        action_source: 'website',
        event_source_url: pageUrl || 'https://blindly.date/',
        user_data: userData,
        custom_data: customData
      }
    ]
  };

  try {
    await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(META_PIXEL_ID)}/events?access_token=${encodeURIComponent(META_CAPI_ACCESS_TOKEN)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    );
  } catch (err) {
    console.error('Error sending Meta CAPI event:', err);
  }
}

// In-memory sliding-window IP rate limiter
const ipHits = new Map();
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_REQUESTS_PER_IP = 6;

function checkRateLimit(ip) {
  if (!ip || ip === '127.0.0.1' || ip === '::1') return false;
  const now = Date.now();
  let history = ipHits.get(ip) || [];
  history = history.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
  if (history.length >= MAX_REQUESTS_PER_IP) {
    ipHits.set(ip, history);
    return true;
  }
  history.push(now);
  ipHits.set(ip, history);
  return false;
}

// Clean old rate limit entries every 15 minutes
if (typeof setInterval !== 'undefined') {
  setInterval(() => {
    const now = Date.now();
    for (const [ip, history] of ipHits.entries()) {
      const valid = history.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
      if (valid.length === 0) ipHits.delete(ip);
      else ipHits.set(ip, valid);
    }
  }, 15 * 60 * 1000).unref?.();
}

function sanitizeField(val, isEmail = false) {
  if (!val || typeof val !== 'string') return '';
  let s = val.trim();
  // Formula Injection prevention for Google Sheets (=, +, -, @)
  if (/^[=+@\-]/.test(s) && !isEmail) {
    s = "'" + s;
  }
  return s.slice(0, 150);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  // 1. Origin / Referer Validation (Anti-CSRF & 3rd-party abuse)
  const origin = req.headers['origin'] || '';
  const referer = req.headers['referer'] || '';
  if (origin || referer) {
    const isAllowed = [
      'blindly.date',
      'blindly.in',
      'blindly-website.vercel.app',
      'localhost',
      '127.0.0.1'
    ].some(domain => origin.includes(domain) || referer.includes(domain));
    if (!isAllowed && origin) {
      return res.status(403).json({ ok: false, error: 'Access forbidden from this origin.' });
    }
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch (e) {
      body = {};
    }
  }
  if (!body || typeof body !== 'object') body = {};

  // Extract client IP
  const rawIp = req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '';
  const clientIp = String(rawIp).split(',')[0].trim();

  // 2. Anti-Spam Honeypot Trap
  // If an automated bot filled the invisible field, silently discard without writing to Google Sheet
  if (body.b_hp_check || body.website || body.company_url) {
    return res.status(200).json({ ok: true, num: 4235, existing: false, location: '' });
  }

  // 3. Human Speed Trap (Less than 700ms to open and submit is bot behavior)
  if (body.openTime && (Date.now() - Number(body.openTime) < 700)) {
    return res.status(200).json({ ok: true, num: 4235, existing: false, location: '' });
  }

  // 4. IP Rate Limiting (Prevents flood attacks)
  if (checkRateLimit(clientIp)) {
    return res.status(429).json({
      ok: false,
      error: 'Too many submissions from this connection. Please try again in 10 minutes.'
    });
  }

  // 5. Input Format & Length Verification
  const rawContact = String(body.contact || '').trim();
  if (!rawContact || rawContact.length < 4 || rawContact.length > 100) {
    return res.status(400).json({ ok: false, error: 'Invalid contact information.' });
  }

  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawContact);
  const cleanPhone = rawContact.replace(/[\s()+-]/g, '');
  const isPhone = /^\d{10,14}$/.test(cleanPhone);

  if (!isEmail && !isPhone) {
    return res.status(400).json({ ok: false, error: 'Please enter a valid phone number or email.' });
  }

  // Gender is asked in the modal; pages cached from before it existed send none.
  const GENDERS = ['Woman', 'Man', 'Non-binary'];
  const gender = body.gender == null || body.gender === '' ? '' : String(body.gender);
  if (gender && !GENDERS.includes(gender)) {
    return res.status(400).json({ ok: false, error: 'Please pick a valid gender.' });
  }

  // Extract Vercel IP-based Geolocation Headers
  const headerCity = req.headers['x-vercel-ip-city'] ? decodeURIComponent(req.headers['x-vercel-ip-city']) : '';
  const headerRegion = req.headers['x-vercel-ip-country-region'] || '';
  const headerCountry = req.headers['x-vercel-ip-country'] || '';
  const headerLat = req.headers['x-vercel-ip-latitude'] || '';
  const headerLon = req.headers['x-vercel-ip-longitude'] || '';
  const headerLocString = [headerCity, headerRegion, headerCountry].filter(Boolean).join(', ');

  // Merge client data with server-detected geolocation
  const city = sanitizeField(body.city || headerCity || '');
  const region = sanitizeField(body.region || headerRegion || '');
  const country = sanitizeField(body.country || headerCountry || '');
  const latitude = sanitizeField(body.latitude || headerLat || '');
  const longitude = sanitizeField(body.longitude || headerLon || '');
  const ip = sanitizeField(body.ip || clientIp || '');
  const locString = sanitizeField(body.location || headerLocString || [city, region, country].filter(Boolean).join(', '));
  const contact = sanitizeField(rawContact, isEmail);

  const scriptUrl = process.env.WAITLIST_GOOGLE_SCRIPT_URL || '';
  const normalizedPhone = isPhone ? (cleanPhone.startsWith('91') ? cleanPhone : ('91' + cleanPhone.slice(-10))) : '';
  const sourceName = sanitizeField(body.source || 'Waitlist Modal');
  const pageUrl = sanitizeField(body.page || referer || 'https://blindly.date/');
  const userAgent = sanitizeField(body.ua || req.headers['user-agent'] || '');
  const cookies = parseCookies(req.headers['cookie'] || '');
  const fbp = sanitizeField(body.fbp || cookies._fbp || '');
  const fbc = sanitizeField(body.fbc || cookies._fbc || '');
  const baseEventId = sanitizeField(body.eventId || ('wl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10)));

  // Build secure payload with secret authorization token
  const payloadToGoogle = {
    secret: WAITLIST_SECRET, // Protected shared secret
    contact: contact,
    email: isEmail ? contact : '',
    phone: normalizedPhone,
    gender: gender,
    Gender: gender,
    location: locString,
    Location: locString,
    city: city,
    City: city,
    region: region,
    Region: region,
    state: region,
    State: region,
    country: country,
    Country: country,
    latitude: latitude,
    Latitude: latitude,
    longitude: longitude,
    Longitude: longitude,
    ip: ip,
    IP: ip,
    source: sourceName,
    page: pageUrl,
    ua: userAgent,
    timestamp: new Date().toISOString()
  };

  if (scriptUrl) {
    try {
      const googleRes = await fetch(scriptUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
          'Accept-Encoding': 'gzip, deflate'
        },
        body: JSON.stringify(payloadToGoogle),
        redirect: 'follow'
      });

      if (googleRes.ok) {
        const data = await googleRes.json();
        const confirmedNum = Number(data.num) || 4236;
        const isExisting = !!data.existing;
        if (!isExisting) {
          await sendMetaCapiEvents({
            baseEventId,
            isEmail,
            contact,
            normalizedPhone,
            gender,
            city,
            region,
            country,
            clientIp,
            userAgent,
            pageUrl,
            source: sourceName,
            waitlistNum: confirmedNum,
            fbp,
            fbc
          });
        }
        return res.status(200).json({
          ok: true,
          num: confirmedNum,
          existing: isExisting,
          eventId: baseEventId,
          contact: contact,
          location: locString,
          city: city,
          region: region,
          country: country
        });
      }
    } catch (err) {
      console.error('Error forwarding to Google Sheet:', err);
    }
  }

  // Fallback response if Google Apps Script is momentarily unreachable
  const fallbackNum = 4236 + Math.floor(Math.random() * 20);
  await sendMetaCapiEvents({
    baseEventId,
    isEmail,
    contact,
    normalizedPhone,
    gender,
    city,
    region,
    country,
    clientIp,
    userAgent,
    pageUrl,
    source: sourceName,
    waitlistNum: fallbackNum,
    fbp,
    fbc
  });
  return res.status(200).json({
    ok: true,
    num: fallbackNum,
    existing: false,
    eventId: baseEventId,
    contact: contact,
    location: locString,
    city: city,
    region: region,
    country: country
  });
}
