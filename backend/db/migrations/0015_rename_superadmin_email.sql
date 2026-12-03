-- Replace the legacy bootstrap administrator identity while preserving its
-- user ID, password, roles, audit history, and ownership relationships. Seed
-- subsequently enforces the canonical Super Admin credentials.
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