-- Rename the legacy bootstrap Super Admin email. This preserves the user ID,
-- password, roles, audit history, and ownership relationships. If the target
-- user already exists (for example after a manual account creation), transfer
-- its Super Admin configuration through the seed script instead; do not
-- overwrite or delete either account here.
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
