# website-factory-ci

Shared CI/CD for the Brinovax Website Factory. Every client site repo delegates its
deploy pipeline here instead of carrying its own copy, so the pipeline is maintained in
one place.

## Contents

| Path | What it is |
|---|---|
| `.github/workflows/deploy.yml` | **Reusable workflow** (`workflow_call`). Validates, plans/applies Terraform, precompiles the site, and syncs to S3 + invalidates CloudFront. Dev auto-deploys on push to `main`; prod is manual `workflow_dispatch` gated by the `production` environment. |
| `tools/build/` | `build-site.js` — precompiles the in-browser-Babel React site into static minified JS (drops the ~3 MB Babel download) and generates `sitemap.xml` / `robots.txt` / canonical URLs. |

## How client repos use it

Each client repo's `.github/workflows/deploy.yml` is a thin caller:

```yaml
jobs:
  deploy:
    uses: Bpbrinson/website-factory-ci/.github/workflows/deploy.yml@v1
    secrets: inherit
```

`secrets: inherit` passes the client repo's AWS/GitHub secrets through. Repo **variables**
(`CONTACT_API_ENDPOINT_*`, `SITE_BASE_URL_*`, `ANALYTICS_*`) are read automatically.

This repo is **public on purpose** — it holds no secrets, and public lets client repos
check out the build tool with no token.

## Versioning

Client repos pin to a tag (`@v1`), so changes here can't reach clients until you move/cut a tag.

```sh
# small fix, roll forward in place:
git tag -f v1 && git push -f origin v1

# breaking change, controlled rollout:
git tag v2 && git push origin v2     # then bump the @ref in clients/_base-*/.github/workflows/deploy.yml
```
