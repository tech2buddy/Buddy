-- Security hardening, 30 November 2026.
--
-- The upload policy only checked the top folder, so a student could store unlimited
-- files with any name in their own folder and exhaust project storage for everyone.
-- Uploads must now match the name the site generates
--   <user id>/<document type>-<uuid>.<pdf|jpg|png>
-- with no subfolders, and each student may hold at most 20 files at a time.
-- Existing size (10 MiB) and MIME limits on the bucket still apply.

drop policy if exists "Students upload documents to their own folder" on storage.objects;

create policy "Students upload documents to their own folder"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'student-documents'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
  and pg_catalog.array_length(storage.foldername(name), 1) = 1
  and pg_catalog.split_part(name, '/', 2) ~ '^(south_african_id|proof_of_registration|proof_of_residence|bank_statements)-[0-9a-f-]{36}\.(pdf|jpg|png)$'
  and (
    select pg_catalog.count(*)
    from storage.objects as existing
    where existing.bucket_id = 'student-documents'
      and (storage.foldername(existing.name))[1] = (select auth.uid()::text)
  ) < 20
);
