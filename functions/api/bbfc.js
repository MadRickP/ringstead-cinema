const ADMIN_EMAIL = "rick@prestonmail.co.uk";
const SITE_ORIGIN = "https://ringstead-cinema.pages.dev";
const SUPABASE_URL = "https://tntzppzwkrwohvtpoxvf.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable__QiKh2LA9dtycAE42t1N5A_otDc3pLS";

function response(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function allowedOrigin(request) {
  const origin = request.headers.get("Origin");
  if (origin) return origin === SITE_ORIGIN;
  const referer = request.headers.get("Referer") || "";
  return referer.startsWith(SITE_ORIGIN + "/");
}

async function authorisedUser(request) {
  const header = request.headers.get("Authorization") || "";
  if (!header.startsWith("Bearer ")) return false;

  const token = header.slice(7);
  if (!token) return false;

  const result = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: {
      "apikey": SUPABASE_ANON_KEY,
      "Authorization": "Bearer " + token
    }
  });

  if (!result.ok) return false;
  const user = await result.json();
  return String(user.email || "").toLowerCase() === ADMIN_EMAIL;
}

function decodeEntities(value) {
  const named = {
    "&amp;": "&",
    "&nbsp;": " ",
    "&quot;": '"',
    "&apos;": "'",
    "&rsquo;": "’",
    "&lsquo;": "‘",
    "&rdquo;": "”",
    "&ldquo;": "“",
    "&ndash;": "–",
    "&mdash;": "—",
    "&hellip;": "…"
  };

  return value
    .replace(/&(?:amp|nbsp|quot|apos|rsquo|lsquo|rdquo|ldquo|ndash|mdash|hellip);/gi,
      match => named[match.toLowerCase()] ?? match)
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_match, hex, decimal) => {
      const point = parseInt(hex || decimal, hex ? 16 : 10);
      try { return Number.isFinite(point) ? String.fromCodePoint(point) : ""; }
      catch { return ""; }
    });
}

function textFromHtml(html) {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|svg)[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<\/(?:p|div|li|h[1-6]|section|article|tr|dt|dd|br)[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  ).replace(/\s+/g, " ").trim();
}

function clean(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:])/g, "$1")
    .trim();
}

function between(text, start, end) {
  const expression = new RegExp(start + "\\s*:?\\s*([\\s\\S]*?)\\s*" + end, "i");
  const match = text.match(expression);
  return match ? clean(match[1]) : "";
}

function parseBbfc(html, sourceUrl) {
  const titleMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = titleMatch ? clean(textFromHtml(titleMatch[1])) : "";

  const text = textFromHtml(html);
  const director = between(text, "Director\\s*\\(s\\)", "Production\\s+year");
  const yearMatch = text.match(/Production\\s+year\\s*:?[\\s]*(\\d{4})/i);
  const genre = between(text, "Genre\\s*\\(s\\)", "Approx\\.?\\s+running\\s+minutes");
  const runtimeMatch = text.match(/Approx\\.?\\s+running\\s+minutes\\s*:?\\s*(\\d{2,3})\\s*m\\b/i);
  const cast = between(text, "Cast", "Posters\\s+powered\\s+by\\s+IMDb");

  const distributorMatch = text.match(
    /Use\\s*:?\\s*Cinema\\s+Distributor\\s*:?\\s*([\\w][\\w .,'’&()-]*?)(?=\\s+Content\\s+Advice|\\s+Home\\s+Entertainment|\\s+Trailers|\\s+Bonus\\s+Material|\\s+Industry\\s+Details|$)/i
  );

  const film = {
    ...(title ? { title } : {}),
    ...(director ? { director } : {}),
    ...(yearMatch ? { year: yearMatch[1] } : {}),
    ...(genre ? { genre } : {}),
    ...(runtimeMatch ? { runtime: runtimeMatch[1] + " mins" } : {}),
    ...(cast ? { cast } : {}),
    ...(distributorMatch ? { distributor: clean(distributorMatch[1]) } : {}),
    informationUrl: sourceUrl
  };

  return film;
}

export async function onRequestPost({ request }) {
  if (!allowedOrigin(request)) return response({ error: "Origin not allowed." }, 403);

  if (!await authorisedUser(request)) {
    return response({ error: "Your admin session is invalid or not authorised. Please sign in again." }, 401);
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return response({ error: "The request was not valid JSON." }, 400);
  }

  if (typeof payload.url !== "string" || payload.url.length > 1000) {
    return response({ error: "Please enter a valid BBFC film page address." }, 400);
  }

  let source;
  try {
    source = new URL(payload.url);
  } catch {
    return response({ error: "That does not look like a valid web address." }, 400);
  }

  if (
    source.protocol !== "https:" ||
    source.hostname !== "www.bbfc.co.uk" ||
    !source.pathname.startsWith("/release/")
  ) {
    return response({ error: "Please use a BBFC film page beginning https://www.bbfc.co.uk/release/." }, 400);
  }

  let upstream;
  try {
    upstream = await fetch(source.toString(), {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; RingsteadCinemaFilmImporter/1.0)",
        "Accept": "text/html,application/xhtml+xml"
      },
      redirect: "follow"
    });
  } catch (error) {
    return response({ error: "Could not reach the BBFC page: " + error.message }, 502);
  }

  if (!upstream.ok) {
    return response({ error: "BBFC returned an HTTP " + upstream.status + " response. Please try again later." }, 502);
  }

  if (new URL(upstream.url).hostname !== "www.bbfc.co.uk") {
    return response({ error: "The BBFC page redirected to an unexpected website. Import stopped." }, 502);
  }

  const html = await upstream.text();
  if (html.length > 5_000_000) {
    return response({ error: "The BBFC page was unexpectedly large, so it was not processed." }, 502);
  }

  if (/Just a moment|Checking your browser|Enable JavaScript and cookies/i.test(html)) {
    return response({ error: "BBFC is showing an automated-access check. The page could not be imported this time." }, 502);
  }

  const film = parseBbfc(html, source.toString());
  if (!film.title || !film.director || !film.year) {
    return response({
      error: "The BBFC page opened, but its film details could not be read reliably.",
      found: Object.keys(film)
    }, 422);
  }

  return response({
    success: true,
    sourceUrl: source.toString(),
    film,
    fieldsFound: Object.keys(film)
  });
}
