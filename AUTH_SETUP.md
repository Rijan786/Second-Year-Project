# Authentication setup

The server requires Node.js 22.9 or newer. From the project folder, run:

```powershell
node server.js
```

Then open `http://localhost:5000/auth.html`. You can also use VS Code Live Server: keep `node server.js` running, then open its local URL (for example, `http://127.0.0.1:5500/auth.html`). The auth page automatically sends API requests to port 5000 when served from `localhost` or `127.0.0.1`. Do not open `auth.html` directly from the file system. Alternatively, `npm start` runs the backend when npm is available.

Accounts, reset tokens, and sessions are stored in `data/accounts.sqlite`. On the first start, existing accounts from `data/accounts.json` are imported; the JSON file is left in place as a backup.

Copy `.env.example` to `.env` only if you need to configure the optional providers below.

Optional authentication providers need configuration in `.env`:

- **Password reset:** Set `RESEND_API_KEY` and `EMAIL_FROM` to a Resend API key and verified sender. Set `APP_URL` to the URL users visit.
- **Phone signup verification:** Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_VERIFY_SERVICE_SID` for a Twilio Verify service that supports SMS.
- **Google/GitHub:** Set the matching client ID and secret. Register the callback URLs listed in `.env.example`.

The email reset and phone verification controls return a configuration error until their provider settings are present. Do not commit `.env` or provider credentials.
