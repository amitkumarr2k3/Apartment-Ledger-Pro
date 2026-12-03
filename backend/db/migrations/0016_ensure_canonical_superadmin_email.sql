-- Repair databases where migration 0015 was already recorded but the legacy
-- bootstrap identity is still present. Preserve all foreign-key relationships
-- by renaming the existing rows in place.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE lower(email) = 'admin@cgboulevard.com') THEN
    UPDATE users
       SET email = 'admin@cgboulevard.com'
     WHERE lower(email) = 'admin@example.com';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM allowed_emails WHERE lower(email) = 'admin@cgboulevard.com') THEN
    UPDATE allowed_emails
       SET email = 'admin@cgboulevard.com'
     WHERE lower(email) = 'admin@example.com';
  END IF;
END $$;