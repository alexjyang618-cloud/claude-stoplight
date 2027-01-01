// Notifications sent to the user's phone as well, through ntfy (ntfy.sh, or a
// server of their own): they give the address of a topic, and each
// notification the widget shows is posted to it.
//
// This is the one thing the widget sends anywhere of its own accord, so it is
// off until an address is given, and what is sent is only what the
// notification on the computer says: the session's name, and what it is asking
// or how it ended.
//
// Published as JSON to the server's root, which takes any text as it is; put in
// headers, a title would have to be plain ASCII. This file builds the request;
// main.js sends it.

const TOPIC = /^[-_A-Za-z0-9]{1,64}$/;

// An address as the user typed it: https://ntfy.sh/my-topic. Returns
// { server, topic, auth } or null when it is not one.
function addressOf(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const parts = url.pathname.split('/').filter(Boolean);
  const topic = parts.pop();
  if (!topic || !TOPIC.test(topic)) return null;
  const server = `${url.origin}/${parts.map((p) => `${p}/`).join('')}`;
  // a name and password in the address are sent as a sign-in, not as part of it
  // (ntfy takes a token as a password with no name)
  let auth = null;
  if (url.username || url.password) {
    try {
      auth = `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}`;
    } catch {
      return null; // a % that is not the start of anything
    }
  }
  return { server, topic, auth };
}

const clip = (s, max) => {
  const text = String(s || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text;
};

// The request that posts one notification: { url, options } for fetch, or null
// when the address is not one. `urgent`: Claude is waiting on the user.
function request(value, { title, body, urgent }) {
  const to = addressOf(value);
  if (!to) return null;
  const headers = { 'Content-Type': 'application/json' };
  if (to.auth) headers.Authorization = to.auth;
  const message = { topic: to.topic, title: clip(title, 120) || 'Telltale', message: clip(body, 600) || clip(title, 120) || 'Telltale', priority: urgent ? 4 : 3 };
  return { url: to.server, options: { method: 'POST', headers, body: JSON.stringify(message) } };
}

// Is `text` what an ntfy server answers a notification with (it says it back)?
// Asked where the server sent the request on to another address: on the way the
// post may have become a visit, which any page answers well. `req`: as above.
function isReceipt(text, req) {
  try {
    const got = JSON.parse(text);
    return Boolean(got) && got.event === 'message' && got.topic === JSON.parse(req.options.body).topic;
  } catch {
    return false;
  }
}

module.exports = { addressOf, request, isReceipt };
