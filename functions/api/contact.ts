interface Env {
  GMAIL_CLIENT_ID?: string;
  GMAIL_CLIENT_SECRET?: string;
  GMAIL_REFRESH_TOKEN?: string;
  GMAIL_TO_EMAIL?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sanitizeHeader(input: string): string {
  return input.replace(/[\r\n]+/g, ' ').trim();
}

function base64EncodeUrl(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64EncodeUtf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function getGmailAccessToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string
): Promise<string> {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Failed to refresh Google access token: ${errText}`);
  }

  const data = (await response.json()) as { access_token?: string };
  if (!data.access_token) {
    throw new Error('Google token response did not include an access_token.');
  }
  return data.access_token;
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  try {
    const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, GMAIL_TO_EMAIL } = context.env;

    if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REFRESH_TOKEN) {
      return jsonResponse(
        {
          error:
            'Email service is temporarily unavailable (missing Gmail API credentials). Please contact us via email or WhatsApp.',
        },
        503
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await context.request.json();
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
    }

    const body = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? sanitizeHeader(body.name) : '';
    const email = typeof body.email === 'string' ? sanitizeHeader(body.email) : '';
    const phone = typeof body.phone === 'string' ? sanitizeHeader(body.phone) : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';

    if (!name || !email || !message) {
      return jsonResponse({ error: 'Missing required fields: name, email, message.' }, 400);
    }

    if (!EMAIL_RE.test(email)) {
      return jsonResponse({ error: 'Please enter a valid email address.' }, 400);
    }

    const toEmail = sanitizeHeader(GMAIL_TO_EMAIL || 'Van001@huluntrade.com');
    const emailSubject = `New Contact Form Submission from ${name}`;
    const emailHtml = `
      <h3>New Contact Message</h3>
      <p><strong>Name:</strong> ${escapeHtml(name)}</p>
      <p><strong>Email:</strong> ${escapeHtml(email)}</p>
      <p><strong>Phone:</strong> ${escapeHtml(phone || 'Not provided')}</p>
      <p><strong>Message:</strong></p>
      <p style="white-space: pre-line; background-color: #f7f7f7; padding: 15px; border-radius: 8px; border: 1px solid #ddd;">${escapeHtml(message)}</p>
    `;

    const accessToken = await getGmailAccessToken(
      GMAIL_CLIENT_ID,
      GMAIL_CLIENT_SECRET,
      GMAIL_REFRESH_TOKEN
    );

    const encodedSubject = base64EncodeUtf8(emailSubject);
    const rawMail = [
      `From: ${toEmail}`,
      `To: ${toEmail}`,
      `Reply-To: ${email}`,
      `Subject: =?utf-8?B?${encodedSubject}?=`,
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      emailHtml,
    ].join('\r\n');

    const gmailResponse = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        raw: base64EncodeUrl(rawMail),
      }),
    });

    const responseText = await gmailResponse.text();
    let gmailData: { error?: { message?: string } | string } = {};
    try {
      gmailData = JSON.parse(responseText);
    } catch {
      gmailData = { error: responseText };
    }

    if (!gmailResponse.ok) {
      const errorMsg =
        typeof gmailData.error === 'object' && gmailData.error?.message
          ? gmailData.error.message
          : typeof gmailData.error === 'string'
            ? gmailData.error
            : 'Failed to send email via Gmail API.';
      return jsonResponse({ error: errorMsg }, gmailResponse.status >= 400 ? gmailResponse.status : 500);
    }

    return jsonResponse({ success: true, message: 'Email sent successfully!' }, 200);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal server error.';
    return jsonResponse({ error: message }, 500);
  }
}

export function onRequest(): Response {
  return jsonResponse({ error: 'Method not allowed.' }, 405);
}
