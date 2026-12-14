#!/usr/bin/env bash
set -euo pipefail

# A fresh cluster per run. Never use the developer's compose service or .env URLs.
container=$(docker run --rm -d -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=feedr postgres:17-alpine)
web_dir=''
cleanup() {
  if [[ -n $web_dir ]]; then rm -rf "$web_dir"; fi
  docker rm -f "$container" >/dev/null
}
trap cleanup EXIT
for _ in {1..60}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 0.5
done
docker exec "$container" pg_isready -h 127.0.0.1 -U postgres
address=$(docker port "$container" 5432/tcp)
export DATABASE_URL="postgres://postgres:feedr@$address/postgres"
export TEST_DATABASE_URL="postgres://postgres:feedr@$address/feedr_test"
export CLERK_SECRET_KEY='' CLERK_PUBLISHABLE_KEY='' PHOTO_BUCKET_URL='' BUCKET='' ACCESS_KEY_ID=''

if [[ ${1:-} == e2e ]]; then
  shift
  mkdir -p dist
  web_dir=$(mktemp -d "$PWD/dist/web.XXXXXXXX")
  mkdir "$web_dir/dist"
  # Only this copy has the Clerk alias. The real app and its Metro config stay untouched.
  cp -R apps/mobile/{app.json,package.json,assets,src} e2e/clerk.ts "$web_dir/"
  cp e2e/expo.json "$web_dir/tsconfig.json"
  ln -s "$PWD/apps/mobile/node_modules" "$web_dir/node_modules"
  FEEDR_E2E_DIR="$web_dir" pnpm exec playwright test "$@"
else
  pnpm format:check
  pnpm lint
  pnpm typecheck
  pnpm test
fi
