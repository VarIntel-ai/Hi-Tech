# Platform console

Varintel's own admin portal for the ERP: a separate React app and server, apart from the client app in `frontend/`.
From here Varintel's platform admins make client organisations, rename them, add their domains, switch them off and
on, set their plan and subscription dates, keep their e-invoice portal logins, move them between the shared database
and their own, and see everything that was done.

It talks only to `/api/platform/` on the backend, which answers only:

- at a platform address (the backend's `PLATFORM_HOSTS`), never at a client's address, and
- to a superuser named in `PLATFORM_ADMINS`.

Long tasks (making or moving an organisation) run in the background on the backend; the console follows their log.

## Run it

With docker compose it is the `platform` service, on `PLATFORM_PORT` (default 8081). Open it at a host name listed
in `PLATFORM_HOSTS`, e.g. `console.varintel.ai` (or `platform.localhost:8081` on a laptop).

For development:

```bash
npm install
npm run dev          # http://platform.localhost:5174, API from VITE_PROXY_TARGET (default http://localhost:8000)
```
