-- A finished dish belongs to the whole recipe. A step photo follows that step across edits.
CREATE TABLE recipe_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipe_id uuid NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  step_id uuid REFERENCES recipe_steps(id) ON DELETE CASCADE,
  object_key text NOT NULL UNIQUE,
  caption text,
  position bigint GENERATED ALWAYS AS IDENTITY
);
CREATE INDEX recipe_photos_recipe ON recipe_photos (recipe_id, position);
CREATE INDEX recipe_photos_step ON recipe_photos (step_id);

-- Bucket operations cannot roll back with Postgres. Queue cleanup in the same transaction
-- even when deleting an account, recipe or version cascades to its photos.
CREATE TABLE photo_cleanup (
  object_key text PRIMARY KEY,
  delete_after timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION queue_photo_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO photo_cleanup (object_key) VALUES (OLD.object_key);
  RETURN OLD;
END;
$$;
CREATE TRIGGER deleted_photo AFTER DELETE ON recipe_photos
FOR EACH ROW EXECUTE FUNCTION queue_photo_cleanup();
