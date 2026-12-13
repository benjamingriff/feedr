-- Shared homes. A home is the accounts that share one meal plan and shopping list; every account is
-- in exactly one. Recipes, ingredients and profiles stay with the account that owns them, and the
-- home's cookbook is everyone's recipes, so only the plan (services) moves to the home.

CREATE TABLE households (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A home of one for each account. It takes the account's id, so services.user_id values are
-- already the right household ids below.
INSERT INTO households (id, created_at) SELECT id, created_at FROM users;
ALTER TABLE users ADD COLUMN household_id uuid REFERENCES households(id);
UPDATE users SET household_id = id;
ALTER TABLE users ALTER COLUMN household_id SET NOT NULL;
CREATE INDEX users_household ON users (household_id);

-- The plan belongs to the home. A home nobody is in keeps its plan, unseen.
ALTER TABLE services RENAME COLUMN user_id TO household_id;
ALTER TABLE services DROP CONSTRAINT services_user_id_fkey;
ALTER TABLE services ADD CONSTRAINT services_household_id_fkey
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE;
ALTER INDEX services_user_date RENAME TO services_household_date;

-- People become profiles: each account's one active person, which is them. Their calorie target
-- is optional; portions use a default without one. An account with several active people keeps
-- the earliest as its profile and archives the rest, so their past portions still have a name.
-- An account with none gets a profile with its name.
ALTER TABLE people ALTER COLUMN daily_kcal DROP NOT NULL;
UPDATE people p SET archived_at = now()
WHERE archived_at IS NULL
  AND EXISTS (
    SELECT 1 FROM people q
    WHERE q.user_id = p.user_id AND q.archived_at IS NULL AND (q.created_at, q.id) < (p.created_at, p.id)
  );
INSERT INTO people (user_id, name, slot_split)
SELECT u.id, u.name, '{"breakfast":0.25,"lunch":0.3,"dinner":0.35,"snack":0.1}'
FROM users u
WHERE NOT EXISTS (SELECT 1 FROM people p WHERE p.user_id = u.id AND p.archived_at IS NULL);
CREATE UNIQUE INDEX people_profile ON people (user_id) WHERE archived_at IS NULL;

-- A code that lets one person join a home, once, before it expires.
CREATE TABLE invites (
  code text PRIMARY KEY,
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  used_by uuid REFERENCES users(id) ON DELETE SET NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
