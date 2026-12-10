# Second Year Project

## Run locally

Use Node.js 22.9 or later. From the project root, run:

```sh
npm start
```

Keep the terminal open and visit <http://localhost:5000>. The Node server serves the pages and authentication API together. Do not open the HTML files directly or use VS Code Live Server, because those do not connect to the authentication API.

## User profile

After signing in, accounts without a completed Sangai profile are guided to `/profile.html`. The form saves the profile to the existing SQLite `account_profiles` table using the signed-in account ID. The first server start after this update adds profile fields with a safe schema migration; existing accounts and saved profile details are preserved. Users can open their profile from the home page or dashboard navigation. The profile page is separate from the dashboard and links back to it.

## Admin panel

1. Copy `.env.example` to `.env`.
2. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`. Use a unique password with at least 12 characters; keep `.env` private.
3. Start the server and open <http://localhost:5000/admin.html>.

The admin panel provides platform counts, searchable account records, and booking status updates. Only the configured admin credentials can access its API. Admin sessions end when the server restarts or after eight hours.

In Windows PowerShell, if `npm start` is blocked by the script execution policy, run `node server.js` or `npm.cmd start` instead.

