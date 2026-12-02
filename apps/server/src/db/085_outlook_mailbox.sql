-- A mailbox at Outlook.com. Microsoft stopped taking a password from mail readers on 16 Sept 2024, so it is read with a sign-in the
-- mailbox's owner approves on Microsoft's own page (outlookMailbox.ts). What is kept, sealed, is the token from that approval.
ALTER TABLE mailboxes DROP CONSTRAINT IF EXISTS mailboxes_kind_check;
ALTER TABLE mailboxes ADD CONSTRAINT mailboxes_kind_check CHECK (kind IN ('imap','gmail','outlook'));
