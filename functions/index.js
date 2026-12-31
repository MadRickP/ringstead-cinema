/**
 * Cloudflare Pages Function for the homepage.
 *
 * Facebook and other link-preview crawlers read the HTML response but do not
 * run films.js. This function inserts the current screening's metadata into
 * the HTML on the server, directly from films.json.
 *
 * Consequently, changing films.json is enough to update the homepage's
 * Open Graph and Twitter preview metadata on the next deployment.
 */

function escapeAttribute(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function setMeta(html, attribute, key, value) {
  const escapedKey = escapeRegExp(key);
  const pattern = new RegExp(
    '<meta\\b(?=[^>]*\\b' + attribute + '=["\\']' + escapedKey + '["\\'])[^>]*>',
    'i'
  );
  const tag = '<meta ' + attribute + '="' + key +
    '" content="' + escapeAttribute(value) + '">';

  if (pattern.test(html)) {
    return html.replace(pattern, tag);
  }

  return html.replace(/<\\/head>/i, '  ' + tag + '\\n</head>');
}

function formatScreeningDate(value) {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(String(value ?? ''))) {
    return '';
  }

  const date = new Date(value + 'T12:00:00Z');
  if (Number.isNaN(date.getTime())) return '';

  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(date);
}

function buildDescription(film) {
  const date = formatScreeningDate(film.screeningDate);
  const time = film.screeningTime || '7:30pm';
  const title = film.title || 'our next screening';

  return 'Join us for ' + title +
    (date ? ' on ' + date : '') +
    ' at ' + time +
    ' at Ringstead Village Hall. Tickets £5, including tea and coffee.';
}

function applySocialMetadata(html, film, requestUrl) {
  if (!film || !film.title || !film.poster) return html;

  const url = new URL(requestUrl);
  const canonicalUrl = url.origin + '/';
  const imageUrl = new URL(film.poster, canonicalUrl).href;
  const description = buildDescription(film);
  const title = film.title + ' | Ringstead Cinema';
  const imageAlt = film.posterAlt || (film.title + ' poster');

  const metadata = [
    ['name', 'description', description],
    ['property', 'og:type', 'website'],
    ['property', 'og:site_name', 'Ringstead Cinema'],
    ['property', 'og:url', canonicalUrl],
    ['property', 'og:title', title],
    ['property', 'og:description', description],
    ['property', 'og:image', imageUrl],
    ['property', 'og:image:secure_url', imageUrl],
    ['property', 'og:image:type', imageUrl.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'],
    ['property', 'og:image:alt', imageAlt],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:title', title],
    ['name', 'twitter:description', description],
    ['name', 'twitter:image', imageUrl]
  ];

  for (const [attribute, key, value] of metadata) {
    html = setMeta(html, attribute, key, value);
  }

  return html;
}

export async function onRequestGet(context) {
  // Let Pages serve the normal homepage first.
  const pageResponse = await context.next();

  if (!pageResponse.ok) return pageResponse;

  try {
    const filmsResponse = await context.env.ASSETS.fetch(
      new URL('/films.json', context.request.url)
    );

    if (!filmsResponse.ok) return pageResponse;

    const films = await filmsResponse.json();
    if (!films.current) return pageResponse;

    const html = await pageResponse.text();
    const updatedHtml = applySocialMetadata(
      html,
      films.current,
      context.request.url
    );

    const headers = new Headers(pageResponse.headers);
    headers.set('content-type', 'text/html; charset=utf-8');
    // The selected film can change; do not let an intermediary keep stale HTML.
    headers.set('cache-control', 'public, max-age=0, must-revalidate');

    return new Response(updatedHtml, {
      status: pageResponse.status,
      statusText: pageResponse.statusText,
      headers
    });
  } catch (error) {
    console.error('Could not generate Ringstead Cinema social metadata:', error);
    // Fail safely: the normal static homepage remains available.
    return pageResponse;
  }
}
