# @feedr/mobile

The feedr iPhone app: Expo SDK 58, Expo Router and React Query. The same screens run on web. It is built to the Paper design described in [`design/README.md`](../../design/README.md), with the decisions the design doesn't cover in [`design/BUILD.md`](../../design/BUILD.md).

From the repository root:

```sh
pnpm install
pnpm dev:api
pnpm dev:mobile
# or through Expo's tunnel, when a firewall blocks the phone (needs `npx expo login`):
pnpm dev:mobile:tunnel
# or, in a browser:
pnpm dev:mobile:web --port 8082
```

Open it in an Expo Go release that supports SDK 58. Run `./scripts/setup.sh` from the repo root first: it writes `.env.local` here with the Clerk publishable key and `EXPO_PUBLIC_API_URL`, which the app bakes in when Metro bundles it (restart with `--clear` after changing them). The Sign in screen has nothing to type: just "Continue with Apple" and "Continue with Google". A production build sets the same two variables to the production Clerk key and `https://` API in its build environment.

## Navigation

There is no tab bar and no native header. Home is the root of one stack, and each pushed screen draws its own top bar with a text back link.

```
Home ─┬─ Meal plan ─┬─ Recipe ─┬─ Cook mode ── Dish-up
      │             │          └─ Dish-up
      │             └─ Cookbook (pick mode)
      ├─ Cookbook ─── Recipe ── Cook mode
      ├─ Shopping list
      ├─ People ───── Person
      └─ Account ─┬─ Appearance
                  ├─ Invite, join or leave a home
                  └─ Delete account
```

| Route | Screen |
|---|---|
| `/` | Home: tonight's dinner, with a button straight into cook mode, and the index. |
| `/plan` | Meal plan: seven days, who eats what, and the week switcher. It opens on today. |
| `/cookbook` | Cookbook: search, owner and meal-type filters. With `date` and `slot` it is in pick mode, and tapping a recipe plans it for everyone at that meal. |
| `/recipe/[id]` | Recipe: the default version, or the planned one when opened with `serviceId`. |
| `/cook/[versionId]` | Cook mode, a full-screen modal: one step at a time, its ingredients and a timer. Takes `recipeId` and an optional `serviceId`. |
| `/service/[id]` | Dish-up: the cooked weight and the grams for each plate. |
| `/shopping` | Shopping list for the week in `week` (its Monday), or this week. |
| `/people`, `/people/[id]` | Everyone in the home and an editor for your own profile. |
| `/account` | Account: profile, your home, settings, sign out and delete. Long-press the account ID for agent tokens. The cooking and reminder settings, export and delete are mocks for now. |
| `/appearance` | Colour palette and light or dark mode, opened from Account. |
| `/account/invite` | Share a single-use code and a link for the current runtime (`feedr://account/join?code=…` in the installed app). Each new code is independent. |
| `/account/join`, `/account/leave` | Preview what moves and confirm the change. |
| `/account/delete` | Preview deleting the account (a mock). |

Sign in (`src/connect.tsx`) isn't a route. The root layout shows it until there is a signed-in account.

## Structure

- `src/theme.ts`: the light and dark tokens, the type roles and the lane widths. Everything follows the system appearance.
- `src/primitives.tsx`: the components from the design (`Text`, `TopBar`, `BackLink`, `PageHead`, `PrimaryButton`, `Row` and its lanes, and so on). Screens are built from these, not from raw styles.
- `src/recipe-parts.tsx`: what the recipe page and cook mode share: ingredient rows, a step's ingredients and where they are named in its text.
- `src/account-parts.tsx`: the account monogram and settings row that Account and its screens share.
- `src/plan.ts`: turns `/plan` into days, slots and dishes, each listing who eats it.
- `src/store.tsx`, `src/connect.tsx`: the API client, the signed-in account and sign-in.
- `src/ticks.ts`, `src/dates.ts`, `src/format.ts`: shopping ticks, date helpers and display formatting.

## Things to know

- **People on the plan.** With one person the plan looks like the design, with kcal at the end of each row. With more, each dish lists who is eating it and their kcal, and the day header shows each person's total.
- **Versions.** The cookbook and pick mode use the default version: the newest adapted one, or the original. A recipe with several versions has a text action that cycles through them.
- **Ingredient terms.** Steps mark the ingredients they are linked to. A step with no links falls back to matching ingredient names in its text.
- **Timers** run only while cook mode is open. Each step keeps its own, so going back to a step shows its countdown. There is no background alarm.
- **Storage.** The signed-in account id is kept in SecureStore on iOS and in AsyncStorage on web; the session itself is Clerk's. Shopping ticks are kept by ingredient name in AsyncStorage per API, account, home and week. Members share the list, while ticks stay on this device. Signing out clears the account, the session and the query cache, and leaves the ticks.
- **Fonts.** Hanken Grotesk and Geist Mono are loaded from `@expo-google-fonts` before the splash screen hides, with Google Sans Medium for both sign-in buttons. Underline offsets only apply on web, because React Native can't move an underline on iOS.
- **Clerk.** Apple and Google sign-in through `useSSO` (a browser flow, so it works in Expo Go), set up by `scripts/setup.sh` (keys in `.env.local`, see `.env.example`). The wizard allowlists the Expo Go redirect `exp://<LAN IP>:8081/--/sso-callback` in Clerk. Without a publishable key or `EXPO_PUBLIC_API_URL` the Sign in screen says sign-in isn't available. Personal tokens are for agents only; the app doesn't sign in with them. Native Clerk client sync is off because the app uses no Clerk native components.
- **Sign-in buttons.** feedr offers Apple alongside Google to meet [App Review guideline 4.8](https://developer.apple.com/app-store/review/guidelines/#login-services). Each button has a 44pt tap target and a visible height of 33pt. That puts the 14pt title at roughly 43% of the button height, as in [Apple’s custom button guidance](https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple), while using [Google’s 14/20 Google Sans Medium](https://developers.google.com/identity/branding-guidelines) for both. Use Apple’s large left-aligned SVG at the full visible height, since its PNGs are for 44pt buttons only. Both logos come from the providers’ kits and live in `assets/sign-in`.
- **App icon.** Each palette has its own icon, in light and dark versions, and picking a palette switches the Home Screen icon to it (iOS tells the person with an alert). Cobalt's is the primary icon; the others are alternate icons from `expo-alternate-app-icons`, so the switch needs a native build and does nothing in Expo Go or on web. After adding a palette or changing its colours, run `pnpm --filter @feedr/mobile icons` to redraw `assets/icons` and update `app.json`.

## Checks

```sh
pnpm typecheck
pnpm test
pnpm lint
pnpm --filter @feedr/mobile export:web
```

The screens were checked on web at 390×844 in light and dark against `design/screens`; the results are in `design/build-shots`. Not yet checked on a physical iPhone: keep-awake, SecureStore, the safe-area insets and dotted underlines. Clerk sign-in is typechecked but needs a configured instance to test.
