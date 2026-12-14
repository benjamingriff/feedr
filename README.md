# feedr

A personal recipe, cooking and meal-planning app for iPhone. Agents create recipes and plans over MCP; the app is for reading recipes, cooking, checking the week and dishing up.

- `apps/api`: Hono REST API and MCP server (`/mcp`) over one service layer, Postgres via Kysely
- `apps/mobile`: Expo Router app (runs in Expo Go), built to the design in [`design/`](design/README.md)
- `packages/core`: shared schemas, types and the portion, dish-up and shopping maths

See [PROPOSAL.md](PROPOSAL.md) for the design.

## Run locally

Requires [mise](https://mise.jdx.dev) (or Node 24 with `corepack enable`), Docker, jq and an iPhone with Expo Go. mise installs the Node and pnpm in `mise.toml` once you `mise trust` the checkout; the wizard does that. Run the setup wizard and follow it:

```bash
./scripts/setup.sh
```

It takes about five minutes and says at every stage what it's doing and what, if anything, you need to do. It installs packages and sets up Postgres, then uses the Clerk CLI to create a Clerk app called "feedr" with Apple and Google sign-in, writing the keys to `.env` and `apps/mobile/.env.local`. It saves the address your phone uses for the API, starts the API, and waits while you sign in with Apple or Google on your phone. Finally it offers to load demo data. Re-running it is safe: finished steps are detected and skipped.

In a new git worktree, `pnpm dev:setup` copies the `.env` files from the main checkout, leaving out `PROD_DATABASE_URL` and any live Clerk key.

Day to day, once setup is done:

```bash
pnpm dev:api        # or: docker compose up -d api
pnpm dev:mobile     # scan the QR code with the Camera app to open it in Expo Go
pnpm dev:mobile:tunnel  # the same through Expo's tunnel, when a firewall blocks the phone (needs `npx expo login`)
```

Your phone still needs to reach the API on this computer (port 4100); the tunnel only carries the app. The app talks to the API over plain HTTP, so on a network you don't control, anyone else on it can read your session or token: use the Tailscale address there, which is encrypted. To run the app in a browser, use `pnpm dev:mobile:web`.

The app has no settings screen for where the API lives. It reads `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` when Metro bundles it: from `apps/mobile/.env.local` locally, and from the build environment for a production build, which uses the production `https://` API and Clerk key.

There is no tab bar. Home shows tonight's dinner, with a button straight into cook mode, above an index of the four sections:

```
Home ─┬─ Meal plan ── Recipe ── Cook mode ── Dish-up
      ├─ Cookbook ─── Recipe ── Cook mode
      ├─ Shopping list
      ├─ People
      └─ Account ── Invite, join or leave a home
```

- **Meal plan** is the week, day by day, with who is eating what. "+ Add dinner" opens the cookbook to pick a recipe for that meal.
- **Cookbook** filters recipes by owner, search and meal type. Choose from breakfast, lunch, dinner and treats. A treat is something sweet, like a weekend bake. Agents write the recipes; the app only reads them.
- **Cook mode** shows one step at a time with that step's ingredients and a timer. Finishing a planned meal leads to **Dish-up**, which turns the cooked weight into grams per plate.
- **Shopping list** is the week's ingredients by aisle. Ticked items move to Ready at the bottom; ticks are kept on the phone.
- **People** holds everyone's profile in your home. You can change only your own targets.
- **Account** shows who's signed in, your home and your settings. Long-press your account ID to show Agent access, which makes a personal token for testing.

The app follows the system's light or dark appearance unless you pin one, and offers five colour palettes, under Account → Colour and mode.

## Recipe photos

**View photos** opens the finished dish and the selected version's step photos in cooking order. A step's **View photo** opens there directly. Swipe or use the arrows, tap to zoom and drag to pan. No photo downloads happen until the gallery opens.

Photo storage is optional. Create a private Railway bucket in the API's environment and reference its `BUCKET`, `ENDPOINT`, `REGION`, `ACCESS_KEY_ID` and `SECRET_ACCESS_KEY` variables on the API service. For a path-style bucket, set `PHOTO_BUCKET_URL` to the full bucket URL instead of `BUCKET` and `ENDPOINT`. Use a separate bucket for development. Only the API needs credentials.

- Call `add_recipe_photo` through MCP with `recipe_id`, `image_base64` (plain base64, JPEG, PNG or WebP up to 6 MiB and 50 megapixels), an optional `caption` and an optional `step_id` from `get_recipe`. Omit the step for a finished dish. Scripts can POST the same JSON without `recipe_id` to `/recipes/:id/photos`.
- Keep the `id` of each retained step when editing a method. A step with photos cannot be dropped until its owner removes them using `delete_recipe_photo` with `recipe_id` and `photo_id`, or `DELETE /recipes/:id/photos/:photoId`.
- Household members can request 15-minute signed links with `GET /recipes/:id/photos`. Anyone with a link can use it until expiry. The legacy `image_url` field is separate from the gallery.
- The API strips metadata and stores a WebP up to 2400 pixels on its longest side. Postgres holds the photo references and a cleanup queue for deleted and interrupted uploads. Archiving preserves photos. The database backup excludes bucket contents.

## Deploy

The API and Postgres run on Railway, which deploys each commit on `main` once CI passes. Phones get changes when you run **Release** in GitHub Actions: an over-the-air update when only JavaScript changed, or a TestFlight build when native code did (a PR that needs one gets the `native change` label). `./scripts/deploy-setup.sh` sets up the accounts this needs; it's safe to re-run.

Friday TestFlight builds are off by default. Set the GitHub Actions repository variable `FRIDAY_TESTFLIGHT` to `true` to check `main` at 22:00 Europe/London each Friday. With CI green on that commit, Release builds and submits once at most, only if no matching build or submission is in progress and no compatible build has more than 14 days left. It uses Apple's expiry when available, otherwise 90 days from upload or successful submission. Scheduled runs never publish over-the-air updates. To retry a failed Friday build, check the run summary and use manual Release.

## Connect an agent (MCP)

In claude.ai (web, desktop and the phone app) or Grok Bot, add a custom connector with the URL `https://<api>/mcp` and sign in with Apple or Google. The connector signs in through Clerk with OAuth, as the same feedr account as the app. `./scripts/connectors-setup.sh` sets this up and checks each step.

From Claude Code, or anything that can send a header, a personal token also works:

```bash
claude mcp add --transport http feedr http://localhost:4100/mcp \
  --header "Authorization: Bearer feedr_…"
```

Then, for example, paste a recipe and say: "Add this to feedr and plan it for dinner on Monday for both of us, then leftovers for Tuesday lunch." The server's MCP instructions explain versions, whole-batch nutrition and portions to the agent, and ask it to tag recipes with a meal type and link each step to the ingredients it uses.

`FEEDR_TOKEN=feedr_… pnpm smoke:mcp` walks the main tools with the official MCP client against a running API.

### How a connector signs in

OAuth is on when the API has `PUBLIC_URL` (its public `https://` address), `CLERK_SECRET_KEY` and `CLERK_PUBLISHABLE_KEY`. Clerk is the authorisation server: the MCP server is registered in the Clerk dashboard under Agents → MCP servers with public clients allowed, so Claude registers with a client ID metadata document. Each hop can be checked by hand:

```bash
curl -i -X POST https://<api>/mcp                          # 401, WWW-Authenticate: Bearer resource_metadata="…"
curl https://<api>/.well-known/oauth-protected-resource/mcp  # resource is https://<api>/mcp, Clerk first
curl https://<clerk frontend api>/.well-known/oauth-authorization-server  # lists S256 and client_id_metadata_document_supported
```

The API accepts a Clerk OAuth token only on `/mcp`, and only if its audience is the `/mcp` URL. It maps the token's Clerk user to a feedr account the same way the app's sign-in does.

## Personal tokens

Personal tokens are for Claude Code, scripts and `pnpm smoke:mcp`; connectors use OAuth and the app signs in with Apple or Google. Create a token for your account in the app: long-press your account ID on Account to show Agent access. From the command line, `pnpm account:create "Token name" <userId>` adds a token to an existing account, and `pnpm account:create "Your name"` makes a new account and prints its first token once. That new account has no Apple or Google login, so the app can't open it, and what an agent adds there won't show in the app. Only the token's SHA-256 hash is stored.

## Shared homes

Every account gets a profile and a home of one at sign-up. A home's members share one meal plan and shopping list, and see each other's recipes and profiles, but each changes only their own.

Enter a code in Account or open an invite link. Both routes show a preview before anyone moves. `POST /home/preview` takes the code to preview joining, or `null` to preview leaving. `POST /home/invites` makes a code that works once, for 7 days. `POST /home/join` with that code moves you into the home: your recipes and profile come with you, and your old plan stays behind. `POST /home/leave` gives you a home of your own again. The home you leave keeps its past, but loses your meals from today on and anything planned after today from your recipes.

## Seed or empty an account

```bash
pnpm account:list            # every account: its id, its login, its home and how much it holds
pnpm seed <userId>           # the demo data: a home with a sample account, Jess, ten recipes and this week's plan
pnpm account:nuke <userId>   # deletes all of an account's data, after you type "nuke"
```

Seeding only fills an empty account in a home of its own, so nuke first to start again. Nuking keeps the account itself and its profile, so your Apple or Google sign-in and agent tokens still work afterwards. In a shared home, nuking moves the account to a home of its own first. The others keep their plan, minus the account's meals from today on and every meal cooked from its recipes.

These use the local database. The `prod:` versions do the same to the production database:

```bash
pnpm prod:account:list
pnpm prod:seed <userId>
pnpm prod:account:nuke <userId>
```

They read `PROD_DATABASE_URL` from the main checkout's `.env` (copy it from Railway → Postgres → Connect → Public Network), so the address lives in one file and works from any worktree. They connect over TLS unless the address sets its own `sslmode`, and if the address isn't set they stop rather than use the local database.

## Checks

Use Node 24 and pnpm with a local Docker daemon.

```bash
pnpm install --frozen-lockfile
pnpm verify                                       # format, lint, types, core and API tests
pnpm exec playwright install --only-shell chromium # once, and after Playwright upgrades
pnpm verify:e2e                                   # Expo web journeys in Chromium
```

Chromium also needs system libraries. On a fresh Debian or Ubuntu host, run `pnpm exec playwright install --with-deps --only-shell chromium` in place of the browser install above, as CI does. On other Linux distributions, install missing libraries with your system package manager.

Each verification command starts and removes its own Postgres container. No app setup, keys or running services are needed. The journeys use the real API and fresh accounts with demo data. Only the temporary Expo copy substitutes Clerk with local personal tokens, so social sign-in and native behaviour are outside this check.

Use `pnpm verify:e2e -g shopping` to run one journey. Failure screenshots are in `dist/test-results/` and in the separate, advisory **Web journeys** workflow on PRs.

You can also run individual checks against your development setup.

```bash
pnpm typecheck
pnpm lint
pnpm format:check  # pnpm format fixes it
pnpm test          # core unit tests + API integration tests (needs Postgres)
```
