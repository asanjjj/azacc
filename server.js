import http from 'node:http';
import { readFileSync } from 'node:fs';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

const kdf = promisify(scrypt);
const sha = s => createHash('sha256').update(s).digest('hex');
const fail = (status, code) => { throw Object.assign(new Error(code), { status }); };

export function createApp(dbPath = process.env.DB_PATH || 'azacc.db') {
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, email TEXT NOT NULL UNIQUE COLLATE NOCASE, pass TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, body TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL REFERENCES posts ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS likes(user_id INTEGER REFERENCES users ON DELETE CASCADE, post_id INTEGER REFERENCES posts ON DELETE CASCADE, PRIMARY KEY(user_id,post_id));
  CREATE TABLE IF NOT EXISTS follows(follower INTEGER REFERENCES users ON DELETE CASCADE, followee INTEGER REFERENCES users ON DELETE CASCADE, PRIMARY KEY(follower,followee), CHECK(follower<>followee));
  CREATE INDEX IF NOT EXISTS posts_user ON posts(user_id,id);
  CREATE INDEX IF NOT EXISTS comments_post ON comments(post_id);`);
  const q = (sql, ...a) => db.prepare(sql).all(...a);
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const hits = new Map();
  const limit = (key, max) => {
    const now = Date.now();
    let h = hits.get(key);
    if (!h || h.reset < now) hits.set(key, h = { n: 0, reset: now + 60000 });
    if (++h.n > max) fail(429, 'rate');
  };
  const text = (v, max) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (!s || s.length > max) fail(400, 'input');
    return s;
  };
  const cookie = (token, age) => `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
  const login = (res, id) => {
    const token = randomBytes(32).toString('hex');
    run('DELETE FROM sessions WHERE expires<?', Date.now());
    run('INSERT INTO sessions VALUES(?,?,?)', sha(token), id, Date.now() + 6048e5);
    res.setHeader('Set-Cookie', cookie(token, 604800));
  };
  const toggle = (table, a, b, x, y) =>
    run(`DELETE FROM ${table} WHERE ${a}=? AND ${b}=?`, x, y).changes || run(`INSERT INTO ${table} VALUES(?,?)`, x, y);

  async function api(req, res, url, body) {
    const route = `${req.method} ${url.pathname.replace(/\/\d+/, '/:id')}`;
    const id = Number(url.pathname.match(/\/(\d+)/)?.[1]);
    const token = req.headers.cookie?.match(/sid=([a-f0-9]{64})/)?.[1];
    const me = token && one('SELECT u.id,u.username FROM sessions s JOIN users u ON u.id=s.user_id WHERE token=? AND expires>?', sha(token), Date.now());

    if (route === 'POST /api/register' || route === 'POST /api/login') {
      limit('auth' + req.socket.remoteAddress, 10);
      const password = typeof body.password === 'string' ? body.password : '';
      if (password.length < 8 || password.length > 128) fail(400, 'password');
      if (route.endsWith('register')) {
        const username = text(body.username, 20), email = text(body.email, 100);
        if (!/^\w{3,20}$/.test(username) || !/^\S+@\S+\.\S+$/.test(email)) fail(400, 'input');
        const salt = randomBytes(16).toString('hex');
        const hash = (await kdf(password, salt, 64)).toString('hex');
        try { login(res, run('INSERT INTO users(username,email,pass) VALUES(?,?,?)', username, email, `${salt}:${hash}`).lastInsertRowid); }
        catch (e) { if (/UNIQUE/.test(e.message)) fail(409, 'taken'); throw e; }
      } else {
        const u = one('SELECT id,pass FROM users WHERE email=?', text(body.email, 100));
        const [salt, hash] = (u?.pass || `x:${'0'.repeat(128)}`).split(':');
        if (!timingSafeEqual(await kdf(password, salt, 64), Buffer.from(hash, 'hex')) || !u) fail(401, 'credentials');
        login(res, u.id);
      }
      return { ok: true };
    }
    if (!me) fail(401, 'auth');
    limit('user' + me.id, 120);
    const postExists = () => one('SELECT 1 FROM posts WHERE id=?', id) || fail(404, 'missing');

    switch (route) {
      case 'GET /api/me': return me;
      case 'POST /api/logout':
        run('DELETE FROM sessions WHERE token=?', sha(token));
        res.setHeader('Set-Cookie', cookie('', 0));
        return { ok: true };
      case 'GET /api/posts': {
        const following = url.searchParams.get('feed') === 'following';
        const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
        return q(`SELECT p.id,p.body,p.created,p.user_id,u.username,
          (SELECT COUNT(*) FROM likes WHERE post_id=p.id) likes,
          (SELECT COUNT(*) FROM comments WHERE post_id=p.id) comments,
          EXISTS(SELECT 1 FROM likes WHERE post_id=p.id AND user_id=?) liked,
          EXISTS(SELECT 1 FROM follows WHERE followee=p.user_id AND follower=?) followed
          FROM posts p JOIN users u ON u.id=p.user_id
          WHERE p.id<? ${following ? 'AND (p.user_id=? OR p.user_id IN (SELECT followee FROM follows WHERE follower=?))' : ''}
          ORDER BY p.id DESC LIMIT 20`, me.id, me.id, before, ...(following ? [me.id, me.id] : []));
      }
      case 'POST /api/posts':
        run('INSERT INTO posts(user_id,body,created) VALUES(?,?,?)', me.id, text(body.body, 500), Date.now());
        return { ok: true };
      case 'DELETE /api/posts/:id':
        if (!run('DELETE FROM posts WHERE id=? AND user_id=?', id, me.id).changes) fail(403, 'forbidden');
        return { ok: true };
      case 'POST /api/posts/:id/like':
        postExists(); toggle('likes', 'user_id', 'post_id', me.id, id);
        return { ok: true };
      case 'GET /api/posts/:id/comments':
        return q('SELECT c.body,u.username FROM comments c JOIN users u ON u.id=c.user_id WHERE post_id=? ORDER BY c.id', id);
      case 'POST /api/posts/:id/comments':
        postExists();
        run('INSERT INTO comments(post_id,user_id,body) VALUES(?,?,?)', id, me.id, text(body.body, 300));
        return { ok: true };
      case 'POST /api/users/:id/follow':
        if (id === me.id || !one('SELECT 1 FROM users WHERE id=?', id)) fail(400, 'input');
        toggle('follows', 'follower', 'followee', me.id, id);
        return { ok: true };
    }
    fail(404, 'missing');
  }

  const page = readFileSync(new URL('./public/index.html', import.meta.url));
  return http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
    try {
      const url = new URL(req.url, 'http://x');
      if (!url.pathname.startsWith('/api/')) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end(page);
      }
      let raw = '';
      for await (const chunk of req) if ((raw += chunk).length > 10000) fail(413, 'input');
      if (req.method !== 'GET' && !req.headers['content-type']?.startsWith('application/json')) fail(415, 'input');
      let body;
      try { body = JSON.parse(raw || '{}') ?? {}; } catch { fail(400, 'input'); }
      const out = await api(req, res, url, body);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(out));
    } catch (e) {
      if (!e.status) console.error(e);
      res.writeHead(e.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.status ? e.message : 'server' }));
    }
  });
}

if (import.meta.main ?? process.argv[1]?.endsWith('server.js')) {
  const port = process.env.PORT || 3000;
  createApp().listen(port, () => console.log(`http://localhost:${port}`));
}
