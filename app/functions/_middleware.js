// Gates the entire site (including the downloaded mp3s under /songs/) behind
// a single shared password, so the public Pages URL doesn't openly
// redistribute copyrighted audio to anyone who finds the link.
//
// Custom cookie-based login page rather than HTTP Basic Auth: Basic Auth's
// browser-native prompt always shows a username field even when only a
// password is needed, which is confusing for a single-shared-password gate.
const COOKIE_NAME = 'gtw_auth'

function loginPage(showError) {
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>歌神爭霸賽</title>
<style>
  body { font-family: -apple-system, 'PingFang TC', 'Noto Sans TC', system-ui, sans-serif; background: #1e1b4b; color: #f5f3ff; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
  form { background: #2e2a63; padding: 2rem; border-radius: 12px; width: 90%; max-width: 320px; box-sizing: border-box; }
  h1 { text-align: center; font-size: 1.3rem; margin-top: 0; }
  input { width: 100%; padding: 0.75rem; margin: 0.75rem 0; border-radius: 8px; border: 1px solid #4c4899; background: #191650; color: #f5f3ff; font-size: 1rem; box-sizing: border-box; }
  button { width: 100%; padding: 0.75rem; border-radius: 8px; border: none; background: #fbbf24; color: #1e1b4b; font-weight: 700; font-size: 1rem; cursor: pointer; }
  p.error { color: #f87171; margin: 0 0 0.5rem; }
</style>
</head>
<body>
<form method="POST" action="/__login">
  <h1>🎤 歌神爭霸賽</h1>
  ${showError ? '<p class="error">密碼錯誤，請再試一次</p>' : ''}
  <input type="password" name="password" placeholder="請輸入密碼" autofocus required>
  <button type="submit">進入</button>
</form>
</body>
</html>`
}

function htmlResponse(body, status = 200) {
  return new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}

function hasValidCookie(request, expected) {
  const cookie = request.headers.get('Cookie') || ''
  return cookie.split(';').some((part) => part.trim() === `${COOKIE_NAME}=${expected}`)
}

// Vite emits <script>/<link> tags with a bare `crossorigin` attribute (no
// credentials), and PWA install/manifest checks have their own credentials
// quirks -- chasing each one individually is fragile. Simpler and more
// robust: only gate the actual page entry point and the copyrighted mp3s;
// app code/icons/manifest carry no sensitive content, so serving them
// without the cookie is harmless and sidesteps all of that entirely.
function isPublicAsset(pathname) {
  return (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/icons/') ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/sw.js' ||
    pathname === '/registerSW.js' ||
    /^\/workbox-[\w.-]+\.js$/.test(pathname) ||
    // Song metadata (titles/artists/years), not the audio itself -- no
    // reason to gate it, and it's fetched by app JS as plain data (not a
    // tag with its own credentials quirks), so this isn't working around
    // a browser-credentials issue like the others above, just narrowing
    // the gate to what actually needs protecting: the mp3s and the page.
    pathname === '/songs/catalog.json' ||
    // Same reasoning as catalog.json above -- lyrics text fetched as plain
    // data by 消音挑戰, not the audio itself.
    pathname === '/songs/lyrics.json'
  )
}

export async function onRequest(context) {
  const { request, env } = context
  const expected = env.SITE_PASSWORD
  const url = new URL(request.url)

  if (isPublicAsset(url.pathname)) {
    return context.next()
  }

  if (url.pathname === '/__login' && request.method === 'POST') {
    const form = await request.formData()
    if (form.get('password') === expected) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: '/',
          // Plain equality cookie is enough for this threat model (keeping
          // a shared party link from being casually redistributed) --
          // Secure + HttpOnly keeps it out of JS and off plain-HTTP.
          'Set-Cookie': `${COOKIE_NAME}=${expected}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000`,
        },
      })
    }
    return htmlResponse(loginPage(true), 401)
  }

  if (hasValidCookie(request, expected)) {
    return context.next()
  }

  return htmlResponse(loginPage(false), 401)
}
