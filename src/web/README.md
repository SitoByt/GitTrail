# GitTrail web playground

This directory contains the static web playground. It can be served locally or deployed directly with GitHub Pages.

## Local preview

From the repository root:

```powershell
node src\web\serve.js
```

Open `http://localhost:4173`.

## GitHub Pages

Publish `src/web` as the Pages source (or configure Pages to serve that folder). The app uses relative module and stylesheet URLs, so it works on project Pages URLs as well as localhost.
