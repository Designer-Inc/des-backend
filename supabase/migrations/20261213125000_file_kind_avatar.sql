-- The API accepts kind = 'avatar' (account avatar upload), but the enum created
-- by the initial schema never had it, so inserts failed. Must sort before
-- 20261213130000_file_visibility.sql, which references the value.
alter type public.file_kind add value if not exists 'avatar';
