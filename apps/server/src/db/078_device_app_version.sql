-- The app version each device last reported (the build shown on its sign-in screen), so the Devices screen can mark the ones that are behind.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS app_version text;
