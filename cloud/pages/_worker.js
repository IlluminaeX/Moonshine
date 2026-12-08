// moonshine-streaming.pages.dev: the home page and the browser player at a short address. Every request is passed on to the
// friends service (same page, same sign-in, same WebSocket), so the address bar keeps this name.
// Upload this folder from the Cloudflare dashboard (Workers & Pages > moonshine-streaming > Create deployment).
const SERVICE = 'https://moonshine.moonshine-streaming.workers.dev';

export default {
  async fetch(request) {
    const url = new URL(request.url);
    // redirect: 'manual' hands the service's own redirects (to Discord, back to the player) to the browser
    return fetch(new Request(SERVICE + url.pathname + url.search, request), { redirect: 'manual' });
  },
};
