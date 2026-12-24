# Turning on Google sign-in

Until this is done, Google buttons stay hidden everywhere; Discord and username + password work without it. It's free.

1. Open https://console.cloud.google.com, sign in, and make a new project called **Moonshine**.
2. Open **Google Auth Platform** (search for it) and press **Get started**. App name: Moonshine. Pick your email as the support email. Audience: **External**. Finish.
3. Open **Audience** and press **Publish app**. Without this only people you list by hand can sign in.
4. Open **Clients** > **Create client**. Type: **Web application**. Under **Authorized redirect URIs** add exactly:
   `https://moonshine.illuminaex.workers.dev/auth/google/callback`
5. Google shows a **Client ID** and a **Client secret**. In a terminal in the `cloud` folder, run these and paste each when asked (never put the secret in chat or in a file):

```powershell
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_SECRET
```

The Google button then shows by itself in every app that has this feature. Moonshine only asks for your Google account's id and email; it keeps the id and a shortened email (like `da…@gmail.com`) that only you see.
